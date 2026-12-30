import { beforeAll, describe, expect, it } from "vitest";
import { createProduct, listUnits } from "@/modules/catalog/service";
import { postOpeningBalance } from "@/modules/inventory/operations";
import { addDays, businessDate } from "@/modules/inventory/rules";
import { importSales } from "@/modules/sales/imports";
import { createBranch } from "@/modules/sites/branches";
import { createWarehouse } from "@/modules/sites/warehouses";
import type { TenantContext } from "@/modules/tenancy/context";
import { addMember, createTenant } from "../../../test/support/factories";
import { createExpenseCategory, recordExpense } from "./expenses";
import {
  archiveScenario,
  createInvestment,
  createScenario,
  listInvestments,
  profitPlanner,
  promotionEffectiveness,
} from "./profitability";
import { lastFullMonths } from "./profitability-rules";

/** Profitability tools (ADR-321). */

let ctx: TenantContext;
let cashier: TenantContext;
let cairo: string;
let empty: string;

beforeAll(async () => {
  ({ ctx } = await createTenant("profitability", { baseCurrency: "EGP" }));
  cashier = (await addMember(ctx, "cashier", {}, "profitability-cashier")).ctx;
  const each = (await listUnits(ctx)).find((u) => u.code === "each")!.id;
  cairo = (await createBranch(ctx, { code: "CAI", name: "Cairo", type: "RESTAURANT" })).id;
  empty = (await createBranch(ctx, { code: "ZZZ", name: "No sales", type: "RESTAURANT" })).id;
  const kitchen = (
    await createWarehouse(ctx, {
      branchId: cairo,
      code: "K1",
      name: "Kitchen",
      type: "KITCHEN_STORE",
    })
  ).id;
  const productId = (
    await createProduct(ctx, {
      sku: "WRAP",
      nameEn: "Wrap",
      type: "FINISHED_GOOD",
      baseUomId: each,
    })
  ).id;
  // Opening stock before the base period, then sales and rent inside it.
  const base = lastFullMonths(businessDate(ctx.timeZone));
  await postOpeningBalance(ctx, {
    warehouseId: kitchen,
    productId,
    quantity: "100",
    uomId: each,
    unitCost: "8",
  });
  const day = addDays(base.to, -3);
  const imported = await importSales(ctx, {
    warehouseId: kitchen,
    text: [
      "date,external_id,item_code,item_type,quantity,net_amount,channel",
      `${day},S-1,WRAP,PRODUCT,30,3000,`,
    ].join("\n"),
  });
  expect(imported).toMatchObject({ ok: true });
  const rent = (
    await createExpenseCategory(ctx, { code: "RENT", name: "Rent", group: "OCCUPANCY" })
  ).id;
  await recordExpense(ctx, {
    branchId: cairo,
    categoryId: rent,
    expenseDate: day,
    description: "Rent",
    netAmount: "900",
  });
}, 60_000);

describe("profitability tools (ADR-321)", () => {
  it("plans from the branch's actual P&L: monthly averages and break-even", async () => {
    const p = await profitPlanner(ctx, cairo);
    expect(p.branch?.code).toBe("CAI");
    expect(p.hasSales).toBe(true);
    // Three months: 3000 sales, 240 cost (30 × 8), 900 rent → monthly 1000, 80, 300.
    expect(p.actual!.sales.toFixed(2)).toBe("1000.00");
    expect(p.actual!.variable.toFixed(2)).toBe("80.00");
    expect(p.actual!.fixed.toFixed(2)).toBe("300.00");
    expect(p.actual!.profit.toFixed(2)).toBe("620.00");
    expect(p.actual!.breakEvenSales?.toFixed(2)).toBe("326.09");
    // A branch with no sales has nothing to plan from.
    expect((await profitPlanner(ctx, empty)).hasSales).toBe(false);
  });

  it("saves what-if scenarios as forecasts, and investment cases with their returns", async () => {
    await createScenario(ctx, {
      branchId: cairo,
      name: "Price +10 %",
      priceChangePct: "10",
      volumeChangePct: "-5",
      fixedCostChange: "50",
    });
    const s = (await profitPlanner(ctx, cairo)).scenarios[0];
    // Sales 1000 × 1.1 × 0.95 = 1045; cost 80 × 0.95 = 76; fixed 350 → 619, one less than actual.
    expect(s.after.sales.toFixed(2)).toBe("1045.00");
    expect(s.after.profit.toFixed(2)).toBe("619.00");
    expect(s.profitChange.toFixed(2)).toBe("-1.00");
    await expect(
      createScenario(ctx, { branchId: cairo, name: "x", priceChangePct: "-95" }),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    await expect(createScenario(cashier, { branchId: cairo, name: "x" })).rejects.toThrow();

    await createInvestment(ctx, {
      name: "New oven",
      currency: "egp",
      investment: "6000",
      monthlyBenefit: "250",
      months: "36",
      discountRatePct: "12",
      scenarioId: s.id,
    });
    const [c] = await listInvestments(ctx);
    expect(c).toMatchObject({ currency: "EGP", scenario: "Price +10 %" });
    expect(c.returns.paybackMonths?.toString()).toBe("24");
    expect(c.returns.roiPct.toString()).toBe("50");
    expect(c.returns.npv).not.toBeNull();
    await archiveScenario(ctx, s.id);
    expect((await profitPlanner(ctx, cairo)).scenarios).toEqual([]);
  });

  it("shows promotion results only to people who see sales or the P&L", async () => {
    expect(await promotionEffectiveness(ctx)).toEqual([]);
    expect(await promotionEffectiveness(cashier)).toEqual([]);
    await expect(profitPlanner(cashier)).rejects.toThrow();
  });
});
