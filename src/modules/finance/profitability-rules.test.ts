import { describe, expect, it } from "vitest";
import { Decimal } from "@/lib/decimal";
import {
  applyScenario,
  baseFrom,
  investmentReturns,
  lastFullMonths,
  outlook,
  promotionComparison,
} from "./profitability-rules";

/** Profitability tools (ADR-321). */

const d = (v: string | number) => new Decimal(v);

describe("profitability rules (ADR-321)", () => {
  it("takes the last full months before today", () => {
    expect(lastFullMonths("2026-12-30")).toEqual({ from: "2026-09-01", to: "2026-11-30" });
    expect(lastFullMonths("2027-02-10", 1)).toEqual({ from: "2027-01-01", to: "2027-01-31" });
  });

  it("averages the P&L monthly and splits what moves with sales", () => {
    const base = baseFrom(
      {
        SALES: d(30000),
        COST_OF_SALES: d(9000),
        STOCK_LOSSES: d(600),
        OCCUPANCY: d(6000),
        STAFF: d(7500),
        DELIVERY: d(1500),
      },
      3,
      ["DELIVERY"],
    );
    expect(
      [base.sales, base.costOfSales, base.otherVariable, base.fixed].map((x) => x.toFixed(2)),
    ).toEqual(["10000.00", "3000.00", "700.00", "4500.00"]);
  });

  it("works out break-even and the margin of safety", () => {
    const o = outlook({
      sales: d(10000),
      costOfSales: d(3000),
      otherVariable: d(700),
      fixed: d(4500),
    });
    // Contribution 6300 (63 %); break-even 4500 / 0.63 = 7142.86; safety (10000 − 7142.86) / 10000.
    expect(o.profit.toFixed(2)).toBe("1800.00");
    expect(o.contributionPct?.toString()).toBe("63");
    expect(o.breakEvenSales?.toFixed(2)).toBe("7142.86");
    expect(o.marginOfSafetyPct?.toString()).toBe("28.6");
    // Every sale losing money: no break-even.
    expect(
      outlook({ sales: d(100), costOfSales: d(120), otherVariable: d(0), fixed: d(50) })
        .breakEvenSales,
    ).toBeNull();
    expect(
      outlook({ sales: d(0), costOfSales: d(0), otherVariable: d(0), fixed: d(50) })
        .contributionPct,
    ).toBeNull();
  });

  it("applies price, volume, food cost and fixed cost changes", () => {
    const base = {
      months: 3,
      sales: d(10000),
      costOfSales: d(3000),
      otherVariable: d(700),
      fixed: d(4500),
    };
    const s = applyScenario(base, {
      priceChangePct: d(5),
      volumeChangePct: d(-10),
      foodCostChangePct: d(8),
      fixedCostChange: d(300),
    });
    // Sales 10000 × 1.05 × 0.9; cost of sales 3000 × 0.9 × 1.08; other variable keeps its share of sales.
    expect(s.sales.toFixed(2)).toBe("9450.00");
    expect(s.costOfSales.toFixed(2)).toBe("2916.00");
    expect(s.otherVariable.toFixed(2)).toBe("661.50");
    expect(s.fixed.toFixed(2)).toBe("4800.00");
  });

  it("works out payback, return and present value from the figures entered", () => {
    const r = investmentReturns({
      investment: d(24000),
      monthlyBenefit: d(1000),
      months: 36,
      discountRatePct: null,
    });
    expect(r).toMatchObject({ npv: null });
    expect(r.paybackMonths?.toString()).toBe("24");
    expect(r.roiPct.toString()).toBe("50");
    expect(r.net.toFixed(2)).toBe("12000.00");
    // Not paid back within the horizon, or no benefit: no payback.
    expect(
      investmentReturns({
        investment: d(24000),
        monthlyBenefit: d(500),
        months: 36,
        discountRatePct: null,
      }).paybackMonths,
    ).toBeNull();
    expect(
      investmentReturns({
        investment: d(1000),
        monthlyBenefit: d(-10),
        months: 12,
        discountRatePct: null,
      }).paybackMonths,
    ).toBeNull();
    // A discount rate lowers the present value below the plain net.
    const npv = investmentReturns({
      investment: d(24000),
      monthlyBenefit: d(1000),
      months: 36,
      discountRatePct: d(10),
    }).npv!;
    expect(npv.lt(12000) && npv.gt(0)).toBe(true);
  });

  it("compares a promotion's days with the days before, per day", () => {
    const c = promotionComparison(
      { days: 10, units: d(150), net: d(3000), discount: d(450), cost: d(900) },
      { days: 10, units: d(100), net: d(2500), discount: d(0), cost: d(750) },
    );
    expect(c.during.units.toString()).toBe("15");
    expect(c.unitsChangePct?.toString()).toBe("50");
    expect(c.netChangePct?.toString()).toBe("20");
    expect(c.during.margin?.toFixed(2)).toBe("210.00");
    expect(c.marginChangePct?.toString()).toBe("20");
    expect(
      promotionComparison(
        { days: 5, units: d(1), net: d(1), discount: d(0), cost: null },
        { days: 5, units: d(0), net: d(0), discount: d(0), cost: null },
      ).unitsChangePct,
    ).toBeNull();
  });
});
