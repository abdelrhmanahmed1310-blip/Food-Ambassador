import "server-only";
import { z } from "zod";
import { assertPermission } from "@/modules/access/authorize";
import { setProductArchived } from "@/modules/catalog/service";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx } from "@/server/db/transactions";
import { businessRuleViolation, notFound, validationFailed } from "@/server/errors";
import { decideProposal } from "./service";

/** Purchase orders still to be received (their lines would point at an archived product). */
const OPEN_ORDER = ["DRAFT", "PENDING_APPROVAL", "APPROVED", "PARTIALLY_RECEIVED"] as const;

export type DuplicateBlock = "STOCK" | "OPEN_ORDERS" | "RECIPES" | "MENU";

/**
 * What each product of a likely-duplicate group is still used for
 * (DECISIONS.md ADR-250): stock on hand, open purchase orders, active or
 * draft recipes, menu items. Anything in use cannot be archived from here;
 * a person moves it to the product they keep first.
 */
export async function duplicateUse(ctx: TenantContext, productIds: readonly string[]) {
  assertPermission(ctx.grants, "catalog.manage");
  const org = ctx.organizationId;
  const ids = [...productIds];
  return withTenantTx(org, async (tx) => {
    const [stock, orders, recipes, menu, products] = await Promise.all([
      tx.stockBalance.groupBy({
        by: ["productId"],
        where: { organizationId: org, productId: { in: ids }, onHandQuantity: { gt: 0 } },
        _count: true,
      }),
      tx.purchaseOrderLine.groupBy({
        by: ["productId"],
        where: {
          organizationId: org,
          productId: { in: ids },
          purchaseOrder: { status: { in: [...OPEN_ORDER] } },
        },
        _count: true,
      }),
      tx.recipeIngredient.groupBy({
        by: ["productId"],
        where: {
          organizationId: org,
          productId: { in: ids },
          version: { status: { in: ["ACTIVE", "DRAFT"] }, recipe: { archivedAt: null } },
        },
        _count: true,
      }),
      tx.menuItem.groupBy({
        by: ["productId"],
        where: { organizationId: org, productId: { in: ids }, archivedAt: null },
        _count: true,
      }),
      tx.product.findMany({
        where: { organizationId: org, id: { in: ids } },
        select: { id: true, sku: true, nameEn: true, archivedAt: true },
      }),
    ]);
    const count = (rows: Array<{ productId: string | null; _count: number }>, id: string) =>
      rows.find((r) => r.productId === id)?._count ?? 0;
    return ids.flatMap((id) => {
      const p = products.find((x) => x.id === id);
      if (!p) return [];
      const use = {
        stock: count(stock, id),
        openOrders: count(orders, id),
        recipes: count(recipes, id),
        menu: count(menu, id),
      };
      const blocks: DuplicateBlock[] = [
        ...(use.stock ? (["STOCK"] as const) : []),
        ...(use.openOrders ? (["OPEN_ORDERS"] as const) : []),
        ...(use.recipes ? (["RECIPES"] as const) : []),
        ...(use.menu ? (["MENU"] as const) : []),
      ];
      return [{ id, sku: p.sku, name: p.nameEn, archived: p.archivedAt !== null, ...use, blocks }];
    });
  });
}

const mergeSchema = z.object({ keepId: z.string().uuid() }).strict();

/**
 * Keep one product of a data-fix proposal's group and archive the others
 * (ADR-250). Each one still in use is left as it is and listed with why;
 * when all the others are archived the proposal is approved, with a note
 * naming what was kept and archived. Archiving goes through the catalog
 * (its own checks and audit); the proposal through decideProposal.
 */
export async function archiveDuplicates(ctx: TenantContext, proposalId: string, raw: unknown) {
  assertPermission(ctx.grants, "catalog.manage");
  const parsed = mergeSchema.safeParse(raw);
  if (!parsed.success) throw validationFailed(parsed.error);
  const p = await withTenantTx(ctx.organizationId, (tx) =>
    tx.agentProposal.findFirst({
      where: { organizationId: ctx.organizationId, id: proposalId, kind: "DATA_FIX" },
      select: { id: true, status: true, detail: true },
    }),
  );
  if (!p) throw notFound("Proposal");
  if (p.status !== "OPEN")
    throw businessRuleViolation("PROPOSAL_DECIDED", "This proposal was already decided");
  const group =
    ((p.detail as { products?: unknown }).products as
      Array<{ id: string; sku: string }> | undefined) ?? [];
  const keep = group.find((g) => g.id === parsed.data.keepId);
  if (!keep)
    throw businessRuleViolation("NOT_IN_GROUP", "Keep one of the products in this proposal");
  const others = group.filter((g) => g.id !== keep.id);
  const use = await duplicateUse(
    ctx,
    others.map((o) => o.id),
  );
  const archived: string[] = [];
  const kept: Array<{ sku: string; blocks: DuplicateBlock[] }> = [];
  for (const u of use) {
    if (u.archived) {
      archived.push(u.sku);
      continue;
    }
    if (u.blocks.length) {
      kept.push({ sku: u.sku, blocks: u.blocks });
      continue;
    }
    try {
      await setProductArchived(ctx, u.id, true);
      archived.push(u.sku);
    } catch {
      // Stock arrived since the check: leave it for a person.
      kept.push({ sku: u.sku, blocks: ["STOCK"] });
    }
  }
  const done = kept.length === 0;
  if (done)
    await decideProposal(ctx, p.id, {
      decision: "APPROVE",
      note: `Kept ${keep.sku}; archived ${archived.join(", ") || "none"}.`.slice(0, 1000),
    });
  return { kept: keep.sku, archived, stillInUse: kept, decided: done };
}
