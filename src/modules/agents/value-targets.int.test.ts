import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { createProduct, listUnits } from "@/modules/catalog/service";
import { postOpeningBalance } from "@/modules/inventory/operations";
import { addDays, businessDate } from "@/modules/inventory/rules";
import { addMenuItemPrice, createMenuCategory, createMenuItem } from "@/modules/menu/service";
import { createRegister, openShift, submitOrder } from "@/modules/pos/service";
import { createWarehouse } from "@/modules/sites/warehouses";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { updateAgent } from "./service";
import { setValueTargets, valueTargetProgress, valueTargets } from "./value-targets";

/** Monthly targets for what the agents recover or save (ADR-261). */

let ctx: TenantContext;

beforeAll(async () => {
  ({ ctx } = await createTenant("value-targets", { timeZone: "UTC" }));
  await updateAgent(ctx, "INVOICE_MATCHING", { enabled: true, autonomy: "SUGGEST", runHour: 5 });
  const db = getDb();
  const agent = await db.agent.findFirstOrThrow({
    where: { organizationId: ctx.organizationId, kind: "INVOICE_MATCHING" },
  });
  const run = await db.agentRun.create({
    data: {
      organizationId: ctx.organizationId,
      agentId: agent.id,
      trigger: "SCHEDULE",
      status: "SUCCEEDED",
      finishedAt: new Date(),
    },
  });
  for (const [total, currency] of [
    ["300.00", ctx.baseCurrency],
    ["50.00", ctx.baseCurrency],
    ["999.00", ctx.baseCurrency === "USD" ? "EUR" : "USD"],
  ] as const)
    await db.agentProposal.create({
      data: {
        organizationId: ctx.organizationId,
        agentId: agent.id,
        runId: run.id,
        kind: "CREDIT_REQUEST",
        status: "APPROVED",
        title: `Credit ${total}`,
        detail: { total, currency },
        decidedAt: new Date(),
        decidedByUserId: ctx.userId,
      },
    });
});

describe("value targets (ADR-261)", () => {
  it("are set and cleared by settings managers, in the base currency, audited", async () => {
    expect((await valueTargets(ctx)).map((t) => [t.agent, t.monthlyAmount])).toEqual([
      ["INVOICE_MATCHING", null],
      ["DELIVERY_PAYOUTS", null],
      ["WASTE_EXPIRY", null],
    ]);
    await setValueTargets(ctx, { INVOICE_MATCHING: "500", WASTE_EXPIRY: "200.5" });
    expect((await valueTargets(ctx)).map((t) => [t.agent, t.monthlyAmount, t.currency])).toEqual([
      ["INVOICE_MATCHING", "500.00", ctx.baseCurrency],
      ["DELIVERY_PAYOUTS", null, null],
      ["WASTE_EXPIRY", "200.50", ctx.baseCurrency],
    ]);
    // Left out keeps it; empty clears it.
    await setValueTargets(ctx, { WASTE_EXPIRY: "" });
    expect((await valueTargets(ctx)).map((t) => t.monthlyAmount)).toEqual(["500.00", null, null]);
    const audit = await getDb().auditEvent.findMany({
      where: { organizationId: ctx.organizationId, action: "agent.value_targets_set" },
    });
    expect(audit).toHaveLength(2);
  });

  it("refuses bad amounts, other agents and other people", async () => {
    for (const bad of [
      { INVOICE_MATCHING: "0" },
      { INVOICE_MATCHING: "-5" },
      { INVOICE_MATCHING: "1.234" },
      { MENU_MARGIN: "10" },
    ])
      await expectAppError(setValueTargets(ctx, bad), "VALIDATION_FAILED");
    const analyst = (await addMember(ctx, "analyst", {}, "targets-analyst")).ctx;
    await expectAppError(setValueTargets(analyst, { INVOICE_MATCHING: "1" }), "FORBIDDEN");
  });

  it("measures this month against the target, in its currency only", async () => {
    expect((await valueTargetProgress(ctx))[0]).toMatchObject({
      agent: "INVOICE_MATCHING",
      metric: "CREDITS_REQUESTED",
      month: expect.stringMatching(/^\d{4}-\d{2}$/),
      target: "500.00",
      currency: ctx.baseCurrency,
      achieved: "350.00",
      percent: 70,
      met: false,
    });
  });

  it("splits targets across branches by sales share (ADR-263)", async () => {
    const { aaa, bbb } = await withSales();
    await setValueTargets(ctx, { WASTE_EXPIRY: "100" });
    const all = await valueTargetProgress(ctx);
    const credits = all.find((t) => t.agent === "INVOICE_MATCHING")!;
    // A: 30 of sales, B: 10 → 75 % and 25 %; credits are organization-wide, so no branch amount.
    expect(credits.byBranch.map((b) => [b.branch, b.salesShare, b.target, b.achieved])).toEqual([
      ["AAA", "75.0", "375.00", null],
      ["BBB", "25.0", "125.00", null],
    ]);
    const stock = all.find((t) => t.agent === "WASTE_EXPIRY")!;
    expect(stock.byBranch.map((b) => [b.branch, b.target, b.achieved, b.percent, b.met])).toEqual([
      ["AAA", "75.00", "80.00", 106, true],
      ["BBB", "25.00", "0.00", 0, false],
    ]);
    // A branch manager gets only their branch, not the organization's figures.
    const manager = (
      await addMember(ctx, "branch_manager", { scopeType: "BRANCH", branchId: bbb }, "targets-bm")
    ).ctx;
    const mine = await valueTargetProgress(manager);
    expect(mine.map((t) => [t.agent, t.target, t.met, t.byBranch.map((b) => b.branch)])).toEqual([
      // Branch managers do not see invoice matching.
      ["WASTE_EXPIRY", null, null, ["BBB"]],
    ]);
    void aaa;
  });
});

/** Sales of 30 at A and 10 at B this month, and 80 of stock saved at A. */
async function withSales() {
  const aaa = (await createBranch(ctx, { code: "AAA", name: "A", type: "RESTAURANT" })).id;
  const bbb = (await createBranch(ctx, { code: "BBB", name: "B", type: "RESTAURANT" })).id;
  const units = Object.fromEntries((await listUnits(ctx)).map((u) => [u.code, u.id]));
  const can = (
    await createProduct(ctx, {
      sku: "COLA",
      nameEn: "Cola",
      type: "FINISHED_GOOD",
      baseUomId: units.each,
    })
  ).id;
  const cat = (await createMenuCategory(ctx, { name: "Drinks" })).id;
  const item = (await createMenuItem(ctx, {
    code: "COLA",
    name: "Cola",
    categoryId: cat,
    kind: "ITEM",
    productId: can,
  }))!.id;
  const today = businessDate(ctx.timeZone);
  await addMenuItemPrice(ctx, item, {
    channel: "TAKEAWAY",
    price: "10",
    effectiveFrom: addDays(today, -30),
  });
  const warehouses: string[] = [];
  for (const [branchId, code, orders] of [
    [aaa, "A", 3],
    [bbb, "B", 1],
  ] as const) {
    const warehouseId = (
      await createWarehouse(ctx, { branchId, code: `K${code}`, name: code, type: "KITCHEN_STORE" })
    ).id;
    warehouses.push(warehouseId);
    await postOpeningBalance(ctx, {
      warehouseId,
      productId: can,
      quantity: "10",
      uomId: units.each,
      unitCost: "1",
    });
    const register = (
      await createRegister(ctx, { branchId, warehouseId, code: `T${code}`, name: code })
    ).id;
    await openShift(ctx, register, { openingFloat: "0" });
    for (let i = 0; i < orders; i++)
      await submitOrder(ctx, {
        orderId: randomUUID(),
        registerId: register,
        channel: "TAKEAWAY",
        lines: [{ itemId: item, quantity: "1", optionIds: [] }],
        payments: [{ method: "CASH", amount: "10" }],
      });
  }
  const db = getDb();
  await updateAgent(ctx, "WASTE_EXPIRY", { enabled: true, autonomy: "SUGGEST", runHour: 5 });
  const waste = await db.agent.findFirstOrThrow({
    where: { organizationId: ctx.organizationId, kind: "WASTE_EXPIRY" },
  });
  const run = await db.agentRun.create({
    data: {
      organizationId: ctx.organizationId,
      agentId: waste.id,
      trigger: "SCHEDULE",
      status: "SUCCEEDED",
      finishedAt: new Date(),
    },
  });
  await db.agentProposal.create({
    data: {
      organizationId: ctx.organizationId,
      agentId: waste.id,
      runId: run.id,
      kind: "TRANSFER",
      status: "APPROVED",
      title: "Move milk",
      detail: { value: "80.00", currency: ctx.baseCurrency },
      warehouseId: warehouses[0],
      decidedAt: new Date(),
      decidedByUserId: ctx.userId,
    },
  });
  return { aaa, bbb };
}
