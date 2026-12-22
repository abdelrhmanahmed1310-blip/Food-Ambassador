import "server-only";
import { z } from "zod";
import { Decimal, decimalString } from "@/lib/decimal";
import { hasPermission } from "@/modules/access/authorize";
import { actorOf, recordAudit } from "@/modules/audit/service";
import { planConsumptionInTx, postConsumptionInTx } from "@/modules/inventory/consumption";
import { loadWarehouse } from "@/modules/inventory/context";
import { businessDate } from "@/modules/inventory/rules";
import { idempotencyKeySchema, optionalText, uuidSchema } from "@/modules/shared/schemas";
import { runIdempotent } from "@/modules/shared/idempotency";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx, type Tx } from "@/server/db/transactions";
import { businessRuleViolation, notFound, validationFailed } from "@/server/errors";
import { explodeUseInTx, priceLinesInTx } from "./service";

/**
 * Waste recorded at the kitchen screen (DECISIONS.md ADR-298): a menu item
 * thrown away — burnt, dropped, spoiled — is exploded to what it uses, as a
 * sale would, and written off from the warehouse the branch's tills sell
 * from, with the reason given. Only what stock shows is written off. For the
 * kitchen staff of the station's branch; ingredients thrown away on their own
 * are still written off on the inventory page.
 */

export const KITCHEN_WASTE_REASONS = [
  "SPOILED",
  "DAMAGED",
  "CONTAMINATED",
  "PREPARED_NOT_SOLD",
  "OTHER",
] as const;

/** A menu item (`menu:<id>`) or an ingredient in stock (`product:<id>`, ADR-299). */
const itemRef = z
  .string()
  .trim()
  .transform((v, c) => {
    const [kind, id] = v.split(":");
    if ((kind !== "menu" && kind !== "product") || !uuidSchema.safeParse(id).success) {
      c.addIssue({ code: "custom", message: "invalidOption" });
      return z.NEVER;
    }
    return { kind: kind as "menu" | "product", id: id! };
  });

const wasteSchema = z
  .object({
    item: itemRef,
    // Units of a menu item, or the ingredient's base unit (grams can run high).
    quantity: decimalString({ maxScale: 3, min: "0.001" }).refine((v) => Number(v) <= 10000, {
      error: "invalidNumber",
    }),
    reason: z.enum(KITCHEN_WASTE_REASONS, { error: "invalidOption" }),
    note: optionalText(200),
    idempotencyKey: idempotencyKeySchema,
  })
  .superRefine((v, c) => {
    if (v.reason === "OTHER" && !v.note)
      c.addIssue({ code: "custom", path: ["note"], message: "noteRequired" });
  });

async function loadStationInTx(tx: Tx, ctx: TenantContext, stationId: string) {
  const s = await tx.kitchenStation.findFirst({
    where: { organizationId: ctx.organizationId, id: stationId, archivedAt: null },
    select: { id: true, code: true, branchId: true, branch: { select: { timeZone: true } } },
  });
  if (!s || !hasPermission(ctx.grants, "pos.kitchen", { branchId: s.branchId, warehouseId: "" }))
    throw notFound("Station");
  return s;
}

/** The warehouse the branch's tills sell from (the first by register code). */
async function sellingWarehouseInTx(tx: Tx, ctx: TenantContext, branchId: string) {
  const reg = await tx.posRegister.findFirst({
    where: { organizationId: ctx.organizationId, branchId, archivedAt: null },
    select: { warehouseId: true },
    orderBy: { code: "asc" },
  });
  return reg?.warehouseId ?? null;
}

/**
 * What the waste form offers: the menu items on sale at the branch, and the
 * products the selling warehouse holds (ADR-299), each by name.
 */
export async function kitchenWasteOptions(ctx: TenantContext, stationId: string) {
  return withTenantTx(ctx.organizationId, async (tx) => {
    const s = await loadStationInTx(tx, ctx, stationId);
    const warehouseId = await sellingWarehouseInTx(tx, ctx, s.branchId);
    if (!warehouseId) return { items: [], products: [] };
    const items = await tx.menuItem.findMany({
      where: {
        organizationId: ctx.organizationId,
        archivedAt: null,
        category: { archivedAt: null },
        // Not offered or sold out at the branch: the menu refuses it (ADR-290).
        unavailable: { none: { branchId: s.branchId } },
      },
      select: { id: true, name: true, nameAr: true },
      orderBy: { name: "asc" },
      take: 500,
    });
    const products = await tx.product.findMany({
      where: {
        organizationId: ctx.organizationId,
        archivedAt: null,
        balances: {
          some: { warehouseId, stockStatus: "AVAILABLE", onHandQuantity: { gt: 0 } },
        },
      },
      select: {
        id: true,
        sku: true,
        nameEn: true,
        nameAr: true,
        baseUom: { select: { code: true } },
      },
      orderBy: { nameEn: "asc" },
      take: 500,
    });
    return {
      items,
      products: products.map((p) => ({
        id: p.id,
        sku: p.sku,
        name: p.nameEn,
        nameAr: p.nameAr,
        unit: p.baseUom.code,
      })),
    };
  });
}

export async function recordKitchenWaste(ctx: TenantContext, stationId: string, rawInput: unknown) {
  const parsed = wasteSchema.safeParse(rawInput);
  if (!parsed.success) throw validationFailed(parsed.error);
  const { idempotencyKey, ...input } = parsed.data;
  return runIdempotent(
    ctx,
    { key: idempotencyKey, operation: "kitchen.waste", input: { stationId, ...input } },
    async (tx) => {
      const s = await loadStationInTx(tx, ctx, stationId);
      const warehouseId = await sellingWarehouseInTx(tx, ctx, s.branchId);
      if (!warehouseId)
        throw businessRuleViolation(
          "KITCHEN_WASTE_NO_TILL",
          "The branch has no till to take stock from",
        );
      let use: Map<string, Decimal>;
      let label: string;
      if (input.item.kind === "menu") {
        const priced = await priceLinesInTx(tx, ctx, {
          lines: [{ itemId: input.item.id, quantity: input.quantity, optionIds: [] }],
          channel: "DINE_IN",
          branchId: s.branchId,
          date: businessDate(s.branch.timeZone ?? ctx.timeZone),
          asOf: new Date(),
        }).catch(() => {
          throw businessRuleViolation("KITCHEN_WASTE_ITEM", "This item cannot be recorded here", {
            field: "item",
          });
        });
        use = await explodeUseInTx(tx, ctx, priced.recipeUse, priced.productUse);
        label = priced.lines[0]!.name;
      } else {
        // An ingredient on its own, in its base unit (ADR-299).
        const product = await tx.product.findFirst({
          where: { organizationId: ctx.organizationId, id: input.item.id, archivedAt: null },
          select: { id: true, sku: true },
        });
        if (!product)
          throw businessRuleViolation("KITCHEN_WASTE_ITEM", "This item cannot be recorded here", {
            field: "item",
          });
        use = new Map([[product.id, new Decimal(input.quantity)]]);
        label = product.sku;
      }
      const wh = await loadWarehouse(tx, ctx, warehouseId, "pos.kitchen");
      const plan = await planConsumptionInTx(tx, ctx, wh, use, { partial: true });
      if (plan.picks.length === 0)
        throw businessRuleViolation(
          "KITCHEN_WASTE_NO_STOCK",
          "Nothing this item uses is in stock to write off",
          { field: "item" },
        );
      const doc = await postConsumptionInTx(
        tx,
        ctx,
        wh,
        plan.picks,
        `${s.code}: ${label} ×${input.quantity}${input.note ? ` — ${input.note}` : ""}`,
        { waste: true, reason: input.reason },
      );
      await recordAudit(tx, actorOf(ctx), {
        action: "kitchen.waste_recorded",
        entityType: "kitchen_station",
        entityId: s.id,
        changes: {
          item: `${input.item.kind}:${input.item.id}`,
          quantity: input.quantity,
          reason: input.reason,
          documentId: doc.documentId,
          short: plan.shortages.length,
        },
      });
      return { documentId: doc.documentId, short: plan.shortages.length };
    },
  );
}
