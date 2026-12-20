import "server-only";
import { Decimal } from "@/lib/decimal";
import { accessibleScope, hasPermission, holdsAnyGrant } from "@/modules/access/authorize";
import { businessDate } from "@/modules/inventory/rules";
import { unitUseInTx } from "@/modules/pos/service";
import { batchesToCover } from "@/modules/production/service";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx } from "@/server/db/transactions";
import { forbidden } from "@/server/errors";
import type { NewProposal } from "./replenishment";
import type { Finding, SoldOutSettings } from "./rules";
import { availabilityMove, unitsLeft } from "./sold-out-rules";

/**
 * The sold-out agent (DECISIONS.md ADR-290). At its run hours it works out,
 * per branch, how many units of each menu item the usable stock of the
 * warehouses the branch's tills sell from can still make, its recipe
 * exploded to products. An item below its minimum is proposed sold out on
 * the till at that branch; an item it marked sold out comes back once the
 * stock can make enough again. Items not offered at a branch are left alone.
 * Once trusted it may mark them itself, within its limits.
 */

export function canRunSoldOut(ctx: TenantContext) {
  return (
    (hasPermission(ctx.grants, "menu.manage") || holdsAnyGrant(ctx.grants, "pos.manage")) &&
    holdsAnyGrant(ctx.grants, "inventory.view")
  );
}

const EXAMPLES = 5;
const dec = (v: { toString(): string }) => new Decimal(v.toString());

export async function runSoldOut(
  ctx: TenantContext,
  settings: SoldOutSettings,
  count: () => void,
  now = new Date(),
) {
  if (!canRunSoldOut(ctx)) throw forbidden();
  const org = ctx.organizationId;
  const pos = accessibleScope(ctx.grants, "pos.manage");
  const allBranches = hasPermission(ctx.grants, "menu.manage") || pos.all;
  const inv = accessibleScope(ctx.grants, "inventory.view");
  const data = await withTenantTx(org, async (tx) => {
    const registers = await tx.posRegister.findMany({
      where: {
        organizationId: org,
        archivedAt: null,
        ...(allBranches ? {} : { branchId: { in: pos.branchIds } }),
        ...(inv.all
          ? {}
          : {
              OR: [
                { warehouseId: { in: inv.warehouseIds } },
                { warehouse: { branchId: { in: inv.branchIds } } },
              ],
            }),
      },
      select: {
        branchId: true,
        warehouseId: true,
        branch: { select: { code: true } },
        warehouse: { select: { code: true } },
      },
    });
    const items = await tx.menuItem.findMany({
      where: { organizationId: org, archivedAt: null, category: { archivedAt: null } },
      select: { id: true, name: true, unavailable: { select: { branchId: true, soldOut: true } } },
      orderBy: { name: "asc" },
    });
    const warehouses = [...new Set(registers.map((r) => r.warehouseId))];
    const balances = warehouses.length
      ? await tx.stockBalance.findMany({
          where: {
            organizationId: org,
            warehouseId: { in: warehouses },
            stockStatus: "AVAILABLE",
            onHandQuantity: { gt: 0 },
          },
          select: {
            warehouseId: true,
            productId: true,
            onHandQuantity: true,
            reservedQuantity: true,
            lot: { select: { expiresOn: true, recallHold: true } },
          },
        })
      : [];
    const branches = new Map<string, { code: string; warehouses: Set<string> }>();
    for (const r of registers) {
      const b = branches.get(r.branchId) ?? { code: r.branch.code, warehouses: new Set<string>() };
      b.warehouses.add(r.warehouseId);
      branches.set(r.branchId, b);
    }
    const use = new Map<string, Map<string, Map<string, Decimal> | null>>();
    for (const branchId of branches.keys())
      use.set(
        branchId,
        await unitUseInTx(
          tx,
          ctx,
          items.map((i) => i.id),
          branchId,
        ),
      );
    const warehouseCodes = new Map(registers.map((r) => [r.warehouseId, r.warehouse.code]));
    return { items, balances, branches, use, warehouseCodes };
  });
  count();

  const today = businessDate(ctx.timeZone, now);
  const stock = new Map<string, Map<string, Decimal>>();
  for (const b of data.balances) {
    if (
      b.lot &&
      (b.lot.recallHold || (b.lot.expiresOn && b.lot.expiresOn.toISOString().slice(0, 10) < today))
    )
      continue;
    const w = stock.get(b.warehouseId) ?? new Map<string, Decimal>();
    w.set(
      b.productId,
      (w.get(b.productId) ?? new Decimal(0)).plus(
        dec(b.onHandQuantity).minus(dec(b.reservedQuantity)),
      ),
    );
    stock.set(b.warehouseId, w);
  }

  const findings: Finding[] = [];
  const proposals: NewProposal[] = [];
  let out = 0;
  let back = 0;
  // Preparations that ran short, to propose a batch where it can be made (ADR-294).
  const shortPreps: Array<{ branchId: string; item: string; productId: string; need: Decimal }> =
    [];
  for (const [branchId, b] of data.branches) {
    const uses = data.use.get(branchId)!;
    const moved = { SOLD_OUT: [] as string[], BACK: [] as string[] };
    for (const item of data.items) {
      const mark = item.unavailable.find((u) => u.branchId === branchId);
      // Not offered at this branch: not the agent's to change.
      if (mark && !mark.soldOut) continue;
      const use = uses.get(item.id);
      if (!use) continue;
      const left = unitsLeft(
        use,
        [...b.warehouses].map((w) => stock.get(w) ?? new Map()),
      );
      const move = availabilityMove(left.units, !!mark?.soldOut, settings);
      if (!move) continue;
      moved[move].push(item.name);
      if (move === "SOLD_OUT")
        for (const productId of left.short)
          shortPreps.push({
            branchId,
            item: item.name,
            productId,
            // Enough to put it back on sale: its "back" number of units, less what is there.
            need: use
              .get(productId)!
              .times(Math.max(settings.backUnits, settings.minUnits))
              .minus(
                Decimal.max(
                  ...[...b.warehouses].map((w) => stock.get(w)?.get(productId) ?? new Decimal(0)),
                  new Decimal(0),
                ),
              ),
          });
      proposals.push({
        kind: "AVAILABILITY",
        title:
          `${b.code} · ${item.name} · ${move === "SOLD_OUT" ? "sold out" : "back on sale"}`.slice(
            0,
            200,
          ),
        detail: {
          agentKind: "SOLD_OUT",
          branch: b.code,
          itemId: item.id,
          item: item.name,
          available: move === "BACK",
          units: left.units,
          shortProductIds: move === "SOLD_OUT" ? left.short : [],
        },
        branchId,
        // One open proposal per item and branch: a newer one replaces it.
        entityType: "menu_availability",
        entityId: item.id,
      });
    }
    out += moved.SOLD_OUT.length;
    back += moved.BACK.length;
    if (moved.SOLD_OUT.length)
      findings.push({
        severity: "WARNING",
        code: "SOLD_OUT_LOW",
        params: {
          branch: b.code,
          count: moved.SOLD_OUT.length,
          items: moved.SOLD_OUT.slice(0, EXAMPLES).join(", "),
          min: settings.minUnits,
        },
        link: "menu",
      });
    if (moved.BACK.length)
      findings.push({
        severity: "INFO",
        code: "SOLD_OUT_BACK",
        params: {
          branch: b.code,
          count: moved.BACK.length,
          items: moved.BACK.slice(0, EXAMPLES).join(", "),
        },
        link: "menu",
      });
  }
  // A batch of each preparation that ran short, in the branch's first warehouse the
  // person may produce in, when its ingredients are there (ADR-294).
  const plans = new Map<
    string,
    {
      code: string;
      branchId: string;
      items: Set<string>;
      lines: Map<string, Record<string, unknown>>;
    }
  >();
  for (const sp of shortPreps) {
    const b = data.branches.get(sp.branchId)!;
    const wh = [...b.warehouses]
      .sort()
      .find((w) =>
        hasPermission(ctx.grants, "production.manage", { branchId: sp.branchId, warehouseId: w }),
      );
    if (!wh) continue;
    const batch = await batchesToCover(ctx, {
      warehouseId: wh,
      productId: sp.productId,
      needBase: sp.need,
      today,
    });
    if (!batch) continue;
    const plan = plans.get(wh) ?? {
      code: data.warehouseCodes.get(wh) ?? b.code,
      branchId: sp.branchId,
      items: new Set<string>(),
      lines: new Map(),
    };
    plan.items.add(sp.item);
    const was = plan.lines.get(batch.recipeId);
    if (!was || Number(was.batches) < Number(batch.batches))
      plan.lines.set(batch.recipeId, { ...batch, reason: "SOLD_OUT" });
    plans.set(wh, plan);
  }
  for (const [warehouseId, plan] of plans) {
    const lines = [...plan.lines.values()];
    findings.push({
      severity: "INFO",
      code: "SOLD_OUT_PREP",
      params: {
        warehouse: plan.code,
        count: lines.length,
        recipes: lines.map((l) => `${String(l.recipe)} ×${String(l.batches)}`).join(", "),
        items: [...plan.items].slice(0, EXAMPLES).join(", "),
      },
      link: "production",
    });
    proposals.push({
      kind: "PRODUCE",
      title: `${plan.code} · ${today} · batch to put ${[...plan.items][0]} back`.slice(0, 200),
      detail: {
        agentKind: "SOLD_OUT",
        warehouse: plan.code,
        plannedFor: today,
        forItems: [...plan.items],
        lines,
      },
      warehouseId,
      // One open batch proposal per warehouse from this agent.
      entityType: "warehouse_prep",
      entityId: warehouseId,
    });
  }
  // The products that ran short, by SKU, for the person deciding.
  const shortIds = [
    ...new Set(proposals.flatMap((p) => (p.detail.shortProductIds as string[] | undefined) ?? [])),
  ];
  const skus = shortIds.length
    ? new Map(
        (
          await withTenantTx(org, (tx) =>
            tx.product.findMany({
              where: { organizationId: org, id: { in: shortIds } },
              select: { id: true, sku: true },
            }),
          )
        ).map((x) => [x.id, x.sku]),
      )
    : new Map<string, string>();
  for (const p of proposals) {
    if (p.kind !== "AVAILABILITY") continue;
    const ids = p.detail.shortProductIds as string[];
    delete p.detail.shortProductIds;
    p.detail.short = ids.map((id) => skus.get(id) ?? "?").sort();
  }
  return {
    summary: { branches: data.branches.size, items: data.items.length, soldOut: out, back },
    findings,
    proposals,
  };
}
