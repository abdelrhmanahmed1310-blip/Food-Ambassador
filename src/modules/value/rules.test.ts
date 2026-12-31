import { describe, expect, it } from "vitest";
import { Decimal } from "@/lib/decimal";
import {
  activeMonths,
  add,
  changePct,
  initiativeSchema,
  periodOf,
  returnOnFees,
  type Sums,
} from "./rules";

/** Value Realization rules (ADR-322). */

describe("value realization rules (ADR-322)", () => {
  it("reads a month or a year, with the period before it", () => {
    expect(periodOf("2026-03", "2026-12-31")).toMatchObject({
      kind: "MONTH",
      months: ["2026-03"],
      from: "2026-03-01",
      to: "2026-03-31",
      previous: { key: "2026-02", from: "2026-02-01", to: "2026-02-28" },
    });
    expect(periodOf("2026-01", "2026-12-31").previous.key).toBe("2025-12");
    const y = periodOf("2026", "2026-12-31");
    expect([y.kind, y.months.length, y.previous.key]).toEqual(["YEAR", 12, "2025"]);
    // Anything else: the current month.
    expect(periodOf("nonsense", "2026-12-31").key).toBe("2026-12");
  });

  it("counts an initiative only in the months it ran", () => {
    const year = periodOf("2026", "2026-12-31").months;
    expect(activeMonths({ status: "PLANNED", startedOn: null, endedOn: null }, year)).toBe(0);
    expect(activeMonths({ status: "ACTIVE", startedOn: "2026-10-15", endedOn: null }, year)).toBe(
      3,
    );
    expect(
      activeMonths({ status: "ENDED", startedOn: "2025-11-01", endedOn: "2026-02-10" }, year),
    ).toBe(2);
    expect(activeMonths({ status: "ACTIVE", startedOn: "2027-01-01", endedOn: null }, year)).toBe(
      0,
    );
  });

  it("compares value with fees only within one currency", () => {
    const value: Sums = new Map();
    add(value, "SAR", new Decimal(3000));
    add(value, "EGP", new Decimal(500));
    const fees: Sums = new Map([["SAR", new Decimal(990)]]);
    expect(returnOnFees(value, fees).map((r) => [r.currency, r.multiple.toString()])).toEqual([
      ["SAR", "3"],
    ]);
    expect(returnOnFees(new Map(), fees)[0].multiple.toString()).toBe("0");
  });

  it("works out a change only with a base", () => {
    expect(changePct(new Decimal(110), new Decimal(100))?.toString()).toBe("10");
    expect(changePct(new Decimal(-50), new Decimal(-100))?.toString()).toBe("50");
    expect(changePct(new Decimal(5), new Decimal(0))).toBeNull();
  });

  it("asks for a benefit, and a start date for a running initiative", () => {
    const issues = (v: unknown) => {
      const r = initiativeSchema.safeParse(v);
      return r.success ? [] : r.error.issues.map((i) => i.message);
    };
    expect(issues({ title: "x", category: "WASTE", currency: "SAR", status: "PLANNED" })).toEqual([
      "benefitRequired",
    ]);
    expect(
      issues({
        title: "x",
        category: "WASTE",
        currency: "SAR",
        status: "ACTIVE",
        estimatedHours: "4",
      }),
    ).toEqual(["startDateRequired"]);
    expect(
      issues({
        title: "x",
        category: "ADMIN_TIME",
        currency: "sar",
        status: "PLANNED",
        estimatedHours: "4",
      }),
    ).toEqual([]);
  });
});
