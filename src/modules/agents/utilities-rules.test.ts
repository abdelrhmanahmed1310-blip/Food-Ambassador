import { describe, expect, it } from "vitest";
import { Decimal } from "@/lib/decimal";
import { judgeUtilities, monthEnd, monthsBack, utilitiesFollowUp } from "./utilities-rules";

/** The energy & utilities agent (ADR-262). */
const m = (utilities: string, sales: string) => ({
  utilities: new Decimal(utilities),
  sales: new Decimal(sales),
});
const base = { budget: null, maxSharePercent: 6, risePercent: 20 };

describe("judgeUtilities", () => {
  it("flags a share of sales above the limit", () => {
    const r = judgeUtilities({ ...base, month: m("700", "10000"), before: [] });
    expect(r.flags).toEqual(["SHARE_HIGH"]);
    expect(r.share?.toFixed(1)).toBe("7.0");
    expect(r.rise).toBeNull();
  });

  it("flags a rise faster than sales, against the months before", () => {
    const before = [m("400", "10000"), m("400", "10000"), m("0", "9000")];
    const r = judgeUtilities({ ...base, month: m("500", "10000"), before });
    expect(r.flags).toEqual(["RISE"]);
    expect([r.rise?.toFixed(0), r.salesChange?.toFixed(0), r.average?.toFixed(2)]).toEqual([
      "25",
      "0",
      "400.00",
    ]);
    // The same rise with sales up as much is not flagged.
    const busy = judgeUtilities({ ...base, month: m("500", "12500"), before });
    expect(busy.flags).toEqual([]);
  });

  it("needs two earlier months with utilities for a baseline", () => {
    const r = judgeUtilities({ ...base, month: m("900", "100000"), before: [m("100", "1000")] });
    expect([r.flags, r.rise]).toEqual([[], null]);
  });

  it("flags over budget, and a month with sales but no utilities recorded", () => {
    expect(
      judgeUtilities({ ...base, budget: new Decimal("450"), month: m("500", "20000"), before: [] })
        .flags,
    ).toEqual(["OVER_BUDGET"]);
    expect(judgeUtilities({ ...base, month: m("0", "5000"), before: [] }).flags).toEqual([
      "NOT_RECORDED",
    ]);
    expect(judgeUtilities({ ...base, month: m("0", "0"), before: [] }).flags).toEqual([]);
  });
});

describe("months", () => {
  it("takes the last full month and the ones before, across a year", () => {
    expect(monthsBack("2027-02-10", 3)).toEqual({
      month: "2027-01",
      before: ["2026-12", "2026-11", "2026-10"],
    });
    expect([monthEnd("2026-12"), monthEnd("2027-01")]).toEqual(["2027-01-01", "2027-02-01"]);
  });
});

describe("utilitiesFollowUp", () => {
  it("says why, in both languages", () => {
    const f = utilitiesFollowUp({
      branch: "RUH",
      month: "2027-01",
      currency: "SAR",
      utilities: "500.00",
      flags: ["SHARE_HIGH", "OVER_BUDGET"],
      share: "7.0",
      rise: null,
      budget: "450.00",
    });
    expect(f.title.en).toBe("Review energy and utilities at RUH (2027-01)");
    expect(f.body.en).toContain("7.0% of sales");
    expect(f.body.en).toContain("budget for the month was 450.00 SAR");
    expect(f.body.en).not.toContain("months before");
    expect(f.body.ar).toContain("450.00");
  });
});
