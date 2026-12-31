import { beforeAll, describe, expect, it } from "vitest";
import { Decimal } from "@/lib/decimal";
import { businessDate } from "@/modules/inventory/rules";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant } from "../../../test/support/factories";
import {
  createInitiative,
  endInitiative,
  startInitiative,
  validateInitiative,
  valueReport,
} from "./service";

/** Value Realization Center (ADR-322). */

let ctx: TenantContext;
let admin: TenantContext;
let cashier: TenantContext;
let month: string;

async function expectRule(promise: Promise<unknown>, rule: string) {
  try {
    await promise;
  } catch (e) {
    const err = e as { code?: string; details?: { rule?: string; reason?: string } };
    expect(err.details?.rule ?? err.details?.reason ?? err.code).toBe(rule);
    return;
  }
  throw new Error(`Expected ${rule}`);
}

beforeAll(async () => {
  ({ ctx } = await createTenant("value", { baseCurrency: "SAR" }));
  admin = (await addMember(ctx, "admin", {}, "value-admin")).ctx;
  cashier = (await addMember(ctx, "cashier", {}, "value-cashier")).ctx;
  month = businessDate(ctx.timeZone).slice(0, 7);
  // An issued subscription statement for this month (set up directly: the operator issues these).
  await getDb().billingStatement.create({
    data: {
      organizationId: ctx.organizationId,
      month,
      status: "ISSUED",
      currency: "SAR",
      plan: {},
      lines: [],
      subtotal: new Decimal(1000).toFixed(2),
      total: new Decimal(1000).toFixed(2),
      issuedAt: new Date(),
      issuedBy: "platform-operator@example.test",
    },
  });
});

describe("Value Realization Center (ADR-322)", () => {
  it("keeps estimated and validated value apart, and validates only by someone else with evidence", async () => {
    const empty = await valueReport(ctx, month);
    expect(empty.estimated.initiatives).toEqual([]);
    expect(empty.validated.initiatives).toEqual([]);
    expect(empty.fees.map((f) => f.amount.toFixed(2))).toEqual(["1000.00"]);
    // Nothing validated: a return of zero, not an assumed one.
    expect(empty.roi.validated[0].multiple.toString()).toBe("0");

    const { id } = await createInitiative(ctx, {
      title: "New dairy supplier",
      category: "PROCUREMENT",
      currency: "SAR",
      estimatedMonthly: "2500",
      status: "PLANNED",
    });
    // Planned: counts nothing yet.
    expect((await valueReport(ctx, month)).estimated.initiatives).toEqual([]);
    await expectRule(
      validateInitiative(admin, id, { validatedMonthly: "1", evidence: "x" }),
      "INITIATIVE_NOT_STARTED",
    );
    await startInitiative(ctx, id, { startedOn: `${month}-01` });
    let r = await valueReport(ctx, month);
    expect(r.estimated.initiatives.map((a) => a.amount.toFixed(2))).toEqual(["2500.00"]);
    expect(r.validated.initiatives).toEqual([]);

    await expectRule(
      validateInitiative(ctx, id, { validatedMonthly: "2000", evidence: "Invoices" }),
      "INITIATIVE_SELF_VALIDATION",
    );
    await expect(validateInitiative(admin, id, { validatedMonthly: "2000" })).rejects.toMatchObject(
      { code: "VALIDATION_FAILED" },
    );
    await validateInitiative(admin, id, {
      validatedMonthly: "2000",
      evidence: "Three months of supplier invoices",
    });
    await expectRule(
      validateInitiative(admin, id, { validatedMonthly: "1", evidence: "x" }),
      "INITIATIVE_VALIDATED",
    );
    r = await valueReport(ctx, month);
    // Estimated stays what was expected; validated is what was checked.
    expect(r.estimated.initiatives.map((a) => a.amount.toFixed(2))).toEqual(["2500.00"]);
    expect(r.validated.initiatives.map((a) => a.amount.toFixed(2))).toEqual(["2000.00"]);
    expect(r.roi.validated[0]).toMatchObject({ currency: "SAR" });
    expect(r.roi.validated[0].multiple.toString()).toBe("2");
    expect(r.initiatives[0]).toMatchObject({
      validated: true,
      validatedBy: expect.any(String),
      monthsInPeriod: 1,
    });
  });

  it("counts hours saved apart from money, and stops counting once ended", async () => {
    const { id } = await createInitiative(ctx, {
      title: "Digital temperature logs",
      category: "ADMIN_TIME",
      currency: "SAR",
      estimatedHours: "12",
      status: "ACTIVE",
      startedOn: `${month}-01`,
    });
    expect((await valueReport(ctx, month)).estimated.hours.toString()).toBe("12");
    await expectRule(endInitiative(ctx, id, { endedOn: "2000-01-01" }), "END_BEFORE_START");
    await endInitiative(ctx, id, { endedOn: `${month}-02` });
    // Ended this month: still counts for this month.
    expect(
      (await valueReport(ctx, month)).initiatives.find((i) => i.id === id)?.monthsInPeriod,
    ).toBe(1);
    // A year earlier: not running at all.
    const lastYear = String(Number(month.slice(0, 4)) - 1);
    expect((await valueReport(ctx, lastYear)).estimated.hours.toString()).toBe("0");
  });

  it("shows how the records moved, and is for settings managers only", async () => {
    const r = await valueReport(ctx, month);
    expect(r.actual).not.toBeNull();
    expect(r.actual!.hasSales).toBe(false);
    expect(r.compliance).toMatchObject({ actionsDone: 0, ncsClosed: 0, healthNow: null });
    await expect(valueReport(cashier, month)).rejects.toThrow();
    await expect(
      createInitiative(cashier, {
        title: "x",
        category: "OTHER",
        currency: "SAR",
        estimatedHours: "1",
        status: "PLANNED",
      }),
    ).rejects.toThrow();
  });
});
