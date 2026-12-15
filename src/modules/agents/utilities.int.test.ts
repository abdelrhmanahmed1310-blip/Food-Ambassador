import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { createProduct, listUnits } from "@/modules/catalog/service";
import { createExpenseCategory, recordExpense } from "@/modules/finance/expenses";
import { recordMeterReading } from "@/modules/finance/meters";
import { postOpeningBalance } from "@/modules/inventory/operations";
import { addDays, businessDate } from "@/modules/inventory/rules";
import { addMenuItemPrice, createMenuCategory, createMenuItem } from "@/modules/menu/service";
import { createRegister, openShift, submitOrder } from "@/modules/pos/service";
import { createBranch } from "@/modules/sites/branches";
import { createWarehouse } from "@/modules/sites/warehouses";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant } from "../../../test/support/factories";
import { agentReadiness } from "./readiness";
import { readSettings } from "./rules";
import { runUtilities } from "./utilities";
import { monthsBack } from "./utilities-rules";

/** The energy & utilities agent (ADR-262). */

let ctx: TenantContext;
let aaa: string;
let bbb: string;
let today: string;
let month: string;
/** A moment in the next month, so this month is the last full one. */
let later: Date;

const run = (c: TenantContext, settings = {}) =>
  runUtilities(c, readSettings("UTILITIES", settings), () => undefined, later);

beforeAll(async () => {
  ({ ctx } = await createTenant("utilities-agent", { baseCurrency: "SAR", timeZone: "UTC" }));
  today = businessDate(ctx.timeZone);
  month = today.slice(0, 7);
  const [y, m] = month.split("-").map(Number) as [number, number];
  later = new Date(Date.UTC(m === 12 ? y + 1 : y, m === 12 ? 0 : m, 2, 12));
  aaa = (await createBranch(ctx, { code: "AAA", name: "A", type: "RESTAURANT" })).id;
  bbb = (await createBranch(ctx, { code: "BBB", name: "B", type: "RESTAURANT" })).id;
  const kitchen = (
    await createWarehouse(ctx, { branchId: aaa, code: "KIT", name: "K", type: "KITCHEN_STORE" })
  ).id;
  const units = Object.fromEntries((await listUnits(ctx)).map((u) => [u.code, u.id]));
  const can = (
    await createProduct(ctx, {
      sku: "COLA",
      nameEn: "Cola",
      type: "FINISHED_GOOD",
      baseUomId: units.each,
    })
  ).id;
  await postOpeningBalance(ctx, {
    warehouseId: kitchen,
    productId: can,
    quantity: "50",
    uomId: units.each,
    unitCost: "1",
  });
  const cat = (await createMenuCategory(ctx, { name: "Drinks" })).id;
  const item = (await createMenuItem(ctx, {
    code: "COLA",
    name: "Cola",
    categoryId: cat,
    kind: "ITEM",
    productId: can,
  }))!.id;
  await addMenuItemPrice(ctx, item, {
    channel: "TAKEAWAY",
    price: "10",
    effectiveFrom: addDays(today, -30),
  });
  // Two sales of 10 at each branch this month.
  const kitchenB = (
    await createWarehouse(ctx, { branchId: bbb, code: "KITB", name: "KB", type: "KITCHEN_STORE" })
  ).id;
  await postOpeningBalance(ctx, {
    warehouseId: kitchenB,
    productId: can,
    quantity: "50",
    uomId: units.each,
    unitCost: "1",
  });
  for (const [branchId, warehouseId, code] of [
    [aaa, kitchen, "T1"],
    [bbb, kitchenB, "T2"],
  ] as const) {
    const register = (await createRegister(ctx, { branchId, warehouseId, code, name: code })).id;
    await openShift(ctx, register, { openingFloat: "0" });
    for (let i = 0; i < 2; i++)
      await submitOrder(ctx, {
        orderId: randomUUID(),
        registerId: register,
        channel: "TAKEAWAY",
        lines: [{ itemId: item, quantity: "1", optionIds: [] }],
        payments: [{ method: "CASH", amount: "10" }],
      });
  }
  // Utility bills at A: 2 in each of the two months before, 5 this month; none at B.
  const power = (
    await createExpenseCategory(ctx, { code: "POWER", name: "Electricity", group: "UTILITIES" })
  ).id;
  const prev = monthsBack(`${month}-15`, 2).before;
  for (const [day, net] of [
    [`${prev[0]}-10`, "2"],
    [`${prev[1]}-10`, "2"],
    [today, "5"],
  ] as const)
    await recordExpense(ctx, {
      branchId: aaa,
      categoryId: power,
      expenseDate: day,
      description: "Electricity",
      netAmount: net,
      taxAmount: "0",
    });
  // A utilities budget of 3 for A this month.
  await getDb().branchBudget.create({
    data: {
      organizationId: ctx.organizationId,
      branchId: aaa,
      month: new Date(`${month}-01T00:00:00Z`),
      line: "UTILITIES",
      amount: "3",
      currency: "SAR",
      updatedByUserId: ctx.userId,
    },
  });
});

describe("energy & utilities agent (ADR-262)", () => {
  it("finds a high share, a rise, an over-budget month and sales without bills", async () => {
    const r = await run(ctx);
    const sales = (
      await getDb().posOrder.aggregate({
        where: { organizationId: ctx.organizationId, branchId: aaa },
        _sum: { netAmount: true },
      })
    )._sum.netAmount!.toString();
    expect(r.summary).toEqual({ month, branches: 2, notRecorded: 1, meters: 0 });
    expect(r.findings.map((f) => [f.code, f.params.branch ?? f.params.examples])).toEqual([
      ["UTILITIES_SHARE_HIGH", "AAA"],
      ["UTILITIES_RISE", "AAA"],
      ["UTILITIES_OVER_BUDGET", "AAA"],
      ["UTILITIES_NOT_RECORDED", "BBB"],
    ]);
    expect(r.findings[0]!.params).toMatchObject({ utilities: "5.00", currency: "SAR", month });
    expect(Number(r.findings[0]!.params.sales)).toBeCloseTo(Number(sales), 2);
    expect(r.findings[1]!.params).toMatchObject({ rise: "150", average: "2.00" });
    expect(r.findings[2]!.params).toMatchObject({ budget: "3.00" });
    // One follow-up for A, in both languages, one open per branch.
    expect(r.proposals).toHaveLength(1);
    expect(r.proposals[0]).toMatchObject({
      kind: "FOLLOW_UP",
      branchId: aaa,
      entityType: "branch_utilities",
      entityId: aaa,
      detail: {
        agentKind: "UTILITIES",
        month,
        nextStep: { kind: "CHECK", title: { en: `Review energy and utilities at AAA (${month})` } },
      },
    });
  });

  it("follows its limits", async () => {
    const r = await run(ctx, { maxSharePercent: "50", risePercent: "200" });
    expect(r.findings.map((f) => f.code)).toEqual([
      "UTILITIES_OVER_BUDGET",
      "UTILITIES_NOT_RECORDED",
    ]);
  });

  it("looks only at branches whose expenses the person sees", async () => {
    const manager = (
      await addMember(ctx, "branch_manager", { scopeType: "BRANCH", branchId: bbb }, "util-bbb")
    ).ctx;
    const r = await run(manager);
    expect(r.findings.map((f) => f.code)).toEqual(["UTILITIES_NOT_RECORDED"]);
    expect(r.proposals).toEqual([]);
  });

  it("is ready once utility bills and tills are recorded", async () => {
    const check = (await agentReadiness(ctx)).find((a) => a.kind === "UTILITIES")!;
    expect(check.checks.slice(0, 3).map((c) => [c.key, c.ok])).toEqual([
      ["ACCESS", true],
      ["UTILITY_EXPENSES", true],
      ["REGISTERS", true],
    ]);
  });

  it("finds a jump in use between meter readings, and a reading that went down (ADR-268)", async () => {
    // Electricity at A: 10 a day for two weeks, then 14 a day in the last week.
    for (const [days, value] of [
      [-21, "0"],
      [-14, "70"],
      [-7, "140"],
      [0, "238"],
    ] as const)
      await recordMeterReading(ctx, {
        branchId: aaa,
        meter: "ELECTRICITY",
        readOn: addDays(today, days),
        reading: value,
      });
    // Water at A went down: a new meter or a typing error.
    await recordMeterReading(ctx, {
      branchId: aaa,
      meter: "WATER",
      readOn: addDays(today, -7),
      reading: "100",
    });
    await recordMeterReading(ctx, { branchId: aaa, meter: "WATER", readOn: today, reading: "50" });
    const r = await run(ctx);
    const meter = r.findings.filter((f) => f.code.startsWith("METER_"));
    expect(meter.map((f) => [f.code, f.params.meter])).toEqual(
      expect.arrayContaining([
        ["METER_SPIKE", "ELECTRICITY"],
        ["METER_READING_LOWER", "WATER"],
      ]),
    );
    const spike = meter.find((f) => f.code === "METER_SPIKE")!;
    expect(spike.params).toMatchObject({
      rise: "40",
      perDay: "14.0",
      average: "10.0",
      salesChange: "—",
    });
    expect(r.summary).toMatchObject({ meters: 2 });
    // The branch's follow-up says so too.
    const p = r.proposals.find((x) => x.branchId === aaa)!;
    expect(p.title).toContain("METER_SPIKE");
    const body = (p.detail as { nextStep: { body: { en: string } } }).nextStep.body.en;
    expect(body).toContain("Electricity use per day at AAA rose 40%");
    // Switched off with 0.
    const off = await run(ctx, { meterSpikePercent: "0" });
    expect(off.findings.some((f) => f.code.startsWith("METER_"))).toBe(false);
  });
});
