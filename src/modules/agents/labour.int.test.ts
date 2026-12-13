import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createProduct, listUnits } from "@/modules/catalog/service";
import { createEmployee } from "@/modules/hr/service";
import { postOpeningBalance } from "@/modules/inventory/operations";
import { addDays, businessDate } from "@/modules/inventory/rules";
import { addMenuItemPrice, createMenuCategory, createMenuItem } from "@/modules/menu/service";
import { setProrationBasis, setSalary } from "@/modules/payroll/service";
import { createRegister, openShift, submitOrder } from "@/modules/pos/service";
import { addShift, publishWeek, setRosterSettings } from "@/modules/rosters/service";
import { createBranch } from "@/modules/sites/branches";
import { createWarehouse } from "@/modules/sites/warehouses";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { runLabourSales } from "./labour";
import { readSettings } from "./rules";
import { decideProposal, listProposals, updateAgent } from "./service";

/** The labour vs sales agent (ADR-178). */

let ctx: TenantContext;
let branchId: string;
let today: string;
let hour: number;

beforeAll(async () => {
  ({ ctx } = await createTenant("labour-sales", { baseCurrency: "SAR", timeZone: "Asia/Riyadh" }));
  branchId = (await createBranch(ctx, { code: "OLY", name: "Olaya", type: "RESTAURANT" })).id;
  const kitchen = (
    await createWarehouse(ctx, { branchId, code: "KIT", name: "Kitchen", type: "KITCHEN_STORE" })
  ).id;
  // Two sales of 10 in the current hour.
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
  today = businessDate(ctx.timeZone);
  await addMenuItemPrice(ctx, item, {
    channel: "TAKEAWAY",
    price: "10",
    effectiveFrom: addDays(today, -30),
  });
  const register = (
    await createRegister(ctx, { branchId, warehouseId: kitchen, code: "TILL1", name: "Till 1" })
  ).id;
  await openShift(ctx, register, { openingFloat: "0" });
  let orderedAt = new Date();
  for (let i = 0; i < 2; i++) {
    const o = await submitOrder(ctx, {
      orderId: randomUUID(),
      registerId: register,
      channel: "TAKEAWAY",
      lines: [{ itemId: item, quantity: "1", optionIds: [] }],
      payments: [{ method: "CASH", amount: "10" }],
    });
    orderedAt = (await getDb().posOrder.findUniqueOrThrow({ where: { id: o.id } })).orderedAt;
  }
  // One cook at work for that whole local hour (Riyadh is UTC+3, whole hours).
  const start = new Date(Math.floor(orderedAt.getTime() / 3_600_000) * 3_600_000);
  hour = (start.getUTCHours() + 3) % 24;
  const m = await addMember(ctx, "cashier", {}, "labour-cook");
  const cook = await createEmployee(ctx, {
    firstName: "Ali",
    lastName: "Cook",
    jobTitle: "Cook",
    branchId,
    employmentType: "FULL_TIME",
    hireDate: "2025-01-01",
    userId: m.user.id,
  });
  await setProrationBasis(ctx, { prorationBasis: "THIRTY_DAYS" });
  await setRosterSettings(ctx, {
    graceMinutes: "5",
    overtimeMinimumMinutes: "15",
    standardDailyHours: "8",
    overtimeMultiplier: "",
    overtimeBase: "",
  });
  // 7 200 a month: 7 200 ÷ (30 × 8) = 30 an hour.
  await setSalary(ctx, cook.id, {
    effectiveFrom: "2025-01-01",
    basic: "7200",
    payMethod: "CASH",
    items: [],
  });
  const hh = (h: number) => `${String(h % 24).padStart(2, "0")}:00`;
  await addShift(ctx, {
    employeeId: cook.id,
    branchId,
    day: today,
    startTime: hh(hour),
    endTime: hh(hour + 1),
    breakMinutes: "0",
  });
  // Only published shifts are compared with clock-ins (ADR-128).
  await publishWeek(ctx, { branchId, week: today });
  for (const [kind, at] of [
    ["IN", start],
    ["OUT", new Date(start.getTime() + 3_600_000)],
  ] as const)
    await getDb().attendancePunch.create({
      data: {
        organizationId: ctx.organizationId,
        employeeId: cook.id,
        branchId,
        kind,
        at,
        source: "MANUAL",
        recordedByUserId: ctx.userId,
        reason: "Test",
      },
    });
}, 120_000);

afterAll(async () => {
  await getDb().$disconnect();
});

describe("labour vs sales agent (ADR-178)", () => {
  it("says so when no target is set, and judges nothing", async () => {
    const r = await runLabourSales(ctx, readSettings("LABOUR_SALES", {}), () => undefined);
    expect(r.findings.map((f) => f.code)).toEqual(["LABOUR_TARGETS_MISSING"]);
    expect(r.proposals).toEqual([]);
  });

  it("finds a high labour share and an over-staffed hour, and proposes a roster review", async () => {
    // As if run a week later: this week is then "last week".
    const later = new Date(Date.now() + 7 * 86_400_000);
    const settings = readSettings("LABOUR_SALES", {
      labourTargetPercent: "30",
      minSalesPerLabourHour: "50",
      maxSalesPerLabourHour: "200",
      weeks: "1",
    });
    const r = await runLabourSales(ctx, settings, () => undefined, later);
    // One hour worked at 30 for 20 of sales: 150 %.
    expect(r.findings.find((f) => f.code === "LABOUR_SHARE_HIGH")?.params).toMatchObject({
      branch: "OLY",
      share: "150.0",
      target: "30",
      cost: "30",
      sales: "20.00",
    });
    // 20 of sales for one person in that hour: 20 a labour hour, below 50.
    expect(r.findings.find((f) => f.code === "STAFFING_OVER")?.params).toMatchObject({
      branch: "OLY",
      from: String(hour).padStart(2, "0"),
      staff: "1.0",
      sales: "20.00",
      suggested: "0.2",
    });
    const [p] = r.proposals;
    expect(p).toMatchObject({ kind: "ROSTER_REVIEW", branchId });
    expect((p.detail as { bands: unknown[] }).bands).toHaveLength(1);
  });

  it("is taken on by a branch roster manager; nothing else changes", async () => {
    await updateAgent(ctx, "LABOUR_SALES", {
      enabled: true,
      autonomy: "SUGGEST",
      runHour: "6",
      settings: {},
    });
    const db = getDb();
    const agent = await db.agent.findFirstOrThrow({
      where: { organizationId: ctx.organizationId, kind: "LABOUR_SALES" },
    });
    const run = await db.agentRun.create({
      data: {
        organizationId: ctx.organizationId,
        agentId: agent.id,
        trigger: "MANUAL",
        status: "SUCCEEDED",
        finishedAt: new Date(),
      },
    });
    const p = await db.agentProposal.create({
      data: {
        organizationId: ctx.organizationId,
        agentId: agent.id,
        runId: run.id,
        kind: "ROSTER_REVIEW",
        title: "OLY",
        detail: {
          branch: "OLY",
          week: addDays(today, 7),
          bands: [],
          currency: "SAR",
          weeksLookedAt: 1,
        },
        branchId,
      },
    });
    const cashier = (await addMember(ctx, "cashier", {}, "labour-cashier")).ctx;
    expect((await listProposals(cashier)).items).toEqual([]);
    await expectAppError(decideProposal(cashier, p.id, { decision: "APPROVE" }), "FORBIDDEN");
    const shifts = await db.rosterShift.count({ where: { organizationId: ctx.organizationId } });
    await decideProposal(ctx, p.id, { decision: "APPROVE" });
    expect((await db.agentProposal.findUniqueOrThrow({ where: { id: p.id } })).status).toBe(
      "APPROVED",
    );
    expect(await db.rosterShift.count({ where: { organizationId: ctx.organizationId } })).toBe(
      shifts,
    );
  });
});
