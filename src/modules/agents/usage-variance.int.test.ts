import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { createProduct, listUnits } from "@/modules/catalog/service";
import {
  createCount,
  getCount,
  postCount,
  recordCountedQuantity,
  submitCount,
} from "@/modules/inventory/counts";
import { postOpeningBalance } from "@/modules/inventory/operations";
import { addDays, businessDate } from "@/modules/inventory/rules";
import { addMenuItemPrice, createMenuCategory, createMenuItem } from "@/modules/menu/service";
import { createRegister, openShift, submitOrder } from "@/modules/pos/service";
import { createBranch } from "@/modules/sites/branches";
import { createWarehouse } from "@/modules/sites/warehouses";
import type { TenantContext } from "@/modules/tenancy/context";
import { addMember, createTenant } from "../../../test/support/factories";
import { readSettings } from "./rules";
import { runUsageVariance } from "./usage-variance";

/** The usage variance agent (ADR-271). */

let ctx: TenantContext;
let kitchen: string;
/** Tomorrow: the agent looks at the days ending yesterday, today included. */
let later: Date;

const run = (c: TenantContext, settings = {}) =>
  runUsageVariance(c, readSettings("USAGE_VARIANCE", settings), () => undefined, later);

beforeAll(async () => {
  ({ ctx } = await createTenant("usage-variance", { baseCurrency: "SAR", timeZone: "UTC" }));
  const today = businessDate(ctx.timeZone);
  later = new Date(`${addDays(today, 1)}T12:00:00Z`);
  const branchId = (await createBranch(ctx, { code: "UV", name: "UV", type: "RESTAURANT" })).id;
  kitchen = (
    await createWarehouse(ctx, { branchId, code: "UVK", name: "Kitchen", type: "KITCHEN_STORE" })
  ).id;
  const each = (await listUnits(ctx)).find((u) => u.code === "each")!.id;
  const product = async (sku: string, quantity: string) => {
    const id = (
      await createProduct(ctx, { sku, nameEn: sku, type: "FINISHED_GOOD", baseUomId: each })
    ).id;
    await postOpeningBalance(ctx, {
      warehouseId: kitchen,
      productId: id,
      quantity,
      uomId: each,
      unitCost: "5",
    });
    return id;
  };
  const steak = await product("STEAK", "40");
  const juice = await product("JUICE", "40");
  const cat = (await createMenuCategory(ctx, { name: "Mains" })).id;
  const register = (
    await createRegister(ctx, { branchId, warehouseId: kitchen, code: "T", name: "Till" })
  ).id;
  await openShift(ctx, register, { openingFloat: "0" });
  for (const [code, productId] of [
    ["STEAK", steak],
    ["JUICE", juice],
  ] as const) {
    const item = (
      await createMenuItem(ctx, { code, name: code, categoryId: cat, kind: "ITEM", productId })
    ).id;
    await addMenuItemPrice(ctx, item, {
      channel: "TAKEAWAY",
      price: "20",
      effectiveFrom: addDays(today, -1),
    });
    await submitOrder(ctx, {
      orderId: randomUUID(),
      registerId: register,
      channel: "TAKEAWAY",
      lines: [{ itemId: item, quantity: "10", optionIds: [] }],
      payments: [{ method: "CASH", amount: "200" }],
    });
  }
  // Counted: steak 25 where 30 are expected (5 lost, 50 %); juice as expected.
  const { id } = await createCount(ctx, { warehouseId: kitchen });
  for (const l of (await getCount(ctx, id)).lines)
    await recordCountedQuantity(ctx, id, l.id, {
      countedQuantity: l.product.sku === "STEAK" ? "25" : l.expectedQuantity.toString(),
    });
  await submitCount(ctx, id);
  await postCount(ctx, id);
});

describe("usage variance agent (ADR-271)", () => {
  it("reports an unexplained loss and proposes a recount for the warehouse", async () => {
    const r = await run(ctx);
    expect(r.summary).toMatchObject({ warehouses: 1, products: 2, currency: "SAR" });
    expect(r.findings.map((f) => [f.code, f.params.examples])).toEqual([
      ["USAGE_LOSS_HIGH", "STEAK"],
    ]);
    expect(r.findings[0]!.params).toMatchObject({ warehouse: "UVK", count: 1, loss: "25.00" });
    expect(r.proposals).toHaveLength(1);
    expect(r.proposals[0]).toMatchObject({
      kind: "FOLLOW_UP",
      warehouseId: kitchen,
      entityType: "warehouse_usage",
      entityId: kitchen,
      detail: { agentKind: "USAGE_VARIANCE", nextStep: { kind: "CHECK" } },
    });
    const body = (r.proposals[0]!.detail as { nextStep: { body: { en: string } } }).nextStep.body
      .en;
    expect(body).toContain("lost 25.00 SAR without a reason");
  });

  it("follows its limits", async () => {
    // 50 % is below a 60 % limit; 25 is below a 30 minimum.
    expect((await run(ctx, { variancePercent: "60" })).findings).toEqual([]);
    expect((await run(ctx, { minValue: "30" })).proposals).toEqual([]);
  });

  it("needs to see stock values", async () => {
    const cook = (await addMember(ctx, "kitchen", {}, "variance-cook")).ctx;
    await expect(run(cook)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
