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
import { postOpeningBalance, postWriteOff } from "@/modules/inventory/operations";
import { addDays, businessDate } from "@/modules/inventory/rules";
import { addMenuItemPrice, createMenuCategory, createMenuItem } from "@/modules/menu/service";
import { createRegister, openShift, submitOrder } from "@/modules/pos/service";
import { createBranch } from "@/modules/sites/branches";
import { createWarehouse } from "@/modules/sites/warehouses";
import type { TenantContext } from "@/modules/tenancy/context";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { exportUsageCsv, usageReport } from "./usage";

/** Theoretical against actual usage (ADR-269). */

let ctx: TenantContext;
let today: string;
let kitchen: string;
let branchId: string;

beforeAll(async () => {
  ({ ctx } = await createTenant("usage-report", { baseCurrency: "SAR", timeZone: "UTC" }));
  today = businessDate(ctx.timeZone);
  branchId = (await createBranch(ctx, { code: "USE", name: "Use", type: "RESTAURANT" })).id;
  kitchen = (
    await createWarehouse(ctx, { branchId, code: "UK", name: "Kitchen", type: "KITCHEN_STORE" })
  ).id;
  const units = Object.fromEntries((await listUnits(ctx)).map((u) => [u.code, u.id]));
  const product = async (sku: string, quantity: string) => {
    const id = (
      await createProduct(ctx, { sku, nameEn: sku, type: "FINISHED_GOOD", baseUomId: units.each })
    ).id;
    await postOpeningBalance(ctx, {
      warehouseId: kitchen,
      productId: id,
      quantity,
      uomId: units.each,
      unitCost: "2",
    });
    return id;
  };
  const cola = await product("COLA", "50");
  const lime = await product("LIME", "1");
  const cat = (await createMenuCategory(ctx, { name: "Drinks" })).id;
  const item = async (code: string, productId: string) => {
    const id = (await createMenuItem(ctx, {
      code,
      name: code,
      categoryId: cat,
      kind: "ITEM",
      productId,
    }))!.id;
    await addMenuItemPrice(ctx, id, {
      channel: "TAKEAWAY",
      price: "10",
      effectiveFrom: addDays(today, -30),
    });
    return id;
  };
  const colaItem = await item("COLA", cola);
  const limeItem = await item("LIME", lime);
  const register = (
    await createRegister(ctx, { branchId, warehouseId: kitchen, code: "T1", name: "Till" })
  ).id;
  await openShift(ctx, register, { openingFloat: "0" });
  const sell = (itemId: string, quantity: string) =>
    submitOrder(ctx, {
      orderId: randomUUID(),
      registerId: register,
      channel: "TAKEAWAY",
      lines: [{ itemId, quantity, optionIds: [] }],
      payments: [{ method: "CASH", amount: String(Number(quantity) * 10) }],
    });
  // 10 cola sold; 3 limes sold with only 1 in stock: 2 short.
  await sell(colaItem, "10");
  await sell(limeItem, "3");
  // 3 cola damaged.
  await postWriteOff(ctx, {
    warehouseId: kitchen,
    productId: cola,
    stockStatus: "AVAILABLE",
    quantity: "3",
    uomId: units.each,
    reasonCode: "DAMAGED",
  });
  // Counted: 33 cola where the system expects 37 — 4 gone without a reason.
  const { id } = await createCount(ctx, { warehouseId: kitchen });
  for (const l of (await getCount(ctx, id)).lines)
    await recordCountedQuantity(ctx, id, l.id, {
      countedQuantity: l.product.sku === "COLA" ? "33" : l.expectedQuantity.toString(),
    });
  await submitCount(ctx, id);
  await postCount(ctx, id);
});

describe("usage report (ADR-269)", () => {
  it("splits use into recipe use, waste and unexplained loss", async () => {
    const r = await usageReport(ctx, { from: addDays(today, -1), to: today });
    expect(r.currency).toBe("SAR");
    const cola = r.lines.find((l) => l.product.sku === "COLA")!;
    const q = cola.quantities;
    expect(
      [q.sold, q.theoretical, q.waste, q.countLoss, q.unexplained, q.actual, q.variance].map((x) =>
        x.toFixed(),
      ),
    ).toEqual(["10", "10", "3", "4", "4", "17", "7"]);
    expect(q.variancePercent?.toFixed(0)).toBe("70");
    expect(
      [cola.value.theoretical, cola.value.waste, cola.value.unexplained, cola.value.variance].map(
        (x) => x.toFixed(2),
      ),
    ).toEqual(["20.00", "6.00", "8.00", "14.00"]);
    expect(cola.flags).toEqual(["HIGH_VARIANCE"]);
    expect(cola.lastCountedAt).not.toBeNull();
    // The cola loss comes first: the biggest unexplained value.
    expect(r.lines[0]!.product.sku).toBe("COLA");
  });

  it("counts open POS shortfalls in theoretical use, and flags what was not counted", async () => {
    const r = await usageReport(ctx, { from: today, to: today });
    const lime = r.lines.find((l) => l.product.sku === "LIME")!;
    expect(
      [lime.quantities.sold, lime.quantities.shortfall, lime.quantities.theoretical].map((x) =>
        x.toFixed(),
      ),
    ).toEqual(["1", "2", "3"]);
    // Lime had no stock left to count.
    expect(lime.flags).toEqual(["NOT_COUNTED"]);
    expect(r.notCounted).toBe(1);
    expect(r.total.theoretical.toFixed(2)).toBe("22.00");
  });

  it("is empty for another period, exports, and needs valuation access", async () => {
    expect(
      (await usageReport(ctx, { from: addDays(today, -30), to: addDays(today, -2) })).lines,
    ).toEqual([]);
    const csv = await exportUsageCsv(ctx, { from: today, to: today });
    expect(csv.split("\n")[0]).toContain("theoretical");
    expect(csv).toContain("COLA");
    await expectAppError(
      usageReport(ctx, { from: today, to: addDays(today, -1) }),
      "VALIDATION_FAILED",
    );
    const cook = (await addMember(ctx, "kitchen", {}, "usage-cook")).ctx;
    await expectAppError(usageReport(cook, { from: today, to: today }), "FORBIDDEN");
  });
});
