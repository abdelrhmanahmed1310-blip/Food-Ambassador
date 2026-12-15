import { describe, expect, it } from "vitest";
import { Decimal } from "@/lib/decimal";
import { usageFigures, usageFlags } from "./usage-rules";

/** Theoretical against actual usage (ADR-269). */
const D = (v: string) => new Decimal(v);
const none = {
  sold: D("0"),
  production: D("0"),
  delivered: D("0"),
  shortfall: D("0"),
  waste: D("0"),
  countLoss: D("0"),
  adjusted: D("0"),
};

describe("usageFigures", () => {
  it("adds recipe use, waste and unexplained losses", () => {
    const f = usageFigures({
      ...none,
      sold: D("80"),
      production: D("15"),
      shortfall: D("5"),
      waste: D("4"),
      countLoss: D("7"),
      adjusted: D("-1"),
    });
    expect(
      [f.theoretical, f.waste, f.unexplained, f.actual, f.variance, f.variancePercent].map((x) =>
        x?.toFixed(1),
      ),
    ).toEqual(["100.0", "4.0", "6.0", "110.0", "10.0", "10.0"]);
    expect(usageFlags(f, true)).toEqual(["HIGH_VARIANCE"]);
  });

  it("flags use without a count, and stock found beyond what was expected", () => {
    const f = usageFigures({ ...none, sold: D("10"), countLoss: D("-2") });
    expect(f.variancePercent?.toFixed(0)).toBe("-20");
    expect(usageFlags(f, false)).toEqual(["NOT_COUNTED", "GAIN"]);
  });

  it("has no percent without theoretical use", () => {
    const f = usageFigures({ ...none, waste: D("3") });
    expect([f.variancePercent, f.actual.toFixed(0)]).toEqual([null, "3"]);
    expect(usageFlags(f, false)).toEqual([]);
  });
});
