import { describe, expect, it } from "vitest";
import { Decimal } from "@/lib/decimal";
import { judgeWarehouse, varianceFollowUp } from "./usage-variance-rules";

/** The usage variance agent (ADR-271). */
const D = (v: string) => new Decimal(v);
const line = (
  sku: string,
  pct: string | null,
  unexplained: string,
  theoretical: string,
  counted = true,
) => ({
  sku,
  variancePercent: pct === null ? null : D(pct),
  unexplainedValue: D(unexplained),
  theoreticalValue: D(theoretical),
  counted,
});

describe("judgeWarehouse", () => {
  const lines = [
    line("BEEF", "25", "120", "480"),
    line("OIL", "12", "30", "250"),
    line("SALT", "50", "2", "4"),
    line("RICE", "3", "5", "160"),
    line("LIME", "0", "0", "40", false),
    line("MILK", "-10", "-15", "150"),
  ];

  it("flags losses above the percent and value, biggest first", () => {
    const r = judgeWarehouse(lines, { variancePercent: 10, minValue: D("10") });
    expect(r.high.map((l) => l.sku)).toEqual(["BEEF", "OIL"]);
    expect(r.loss.toFixed(2)).toBe("150.00");
    expect(r.notCounted.map((l) => l.sku)).toEqual(["LIME"]);
    expect(r.gains.map((l) => l.sku)).toEqual(["MILK"]);
  });

  it("follows its limits", () => {
    const r = judgeWarehouse(lines, { variancePercent: 20, minValue: D("0") });
    expect(r.high.map((l) => l.sku)).toEqual(["BEEF", "SALT"]);
  });
});

describe("varianceFollowUp", () => {
  it("says what to recount and check, in both languages", () => {
    const r = judgeWarehouse(
      [line("BEEF", "25", "120", "480"), line("LIME", "0", "0", "40", false)],
      { variancePercent: 10, minValue: D("0") },
    );
    const f = varianceFollowUp({
      warehouse: "K1",
      from: "2027-01-01",
      to: "2027-01-07",
      currency: "SAR",
      ...r,
    });
    expect(f.title.en).toBe("Check stock use at K1 (2027-01-01 – 2027-01-07)");
    expect(f.body.en).toContain("lost 120.00 SAR without a reason");
    expect(f.body.en).toContain("used but not counted: LIME");
    expect(f.body.en).not.toContain("More was found");
    expect(f.body.ar).toContain("BEEF");
  });
});
