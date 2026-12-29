import { describe, expect, it } from "vitest";
import { Decimal } from "@/lib/decimal";
import {
  aggregate,
  DEFAULT_WEIGHTS,
  levelOf,
  lowerIsBetter,
  MEASURE_KEYS,
  recommendations,
  settingsSchema,
  type Measure,
  type MeasureKey,
} from "./rules";

const m = (key: MeasureKey, score: number | null): Measure => ({
  key,
  score,
  figure: score === null ? null : `${score}%`,
  provenance: "CALCULATED",
  link: "x",
});
const all = (score: number | null) => MEASURE_KEYS.map((k) => m(k, score));

describe("Health Index rules (ADR-315)", () => {
  it("uses the brief's weights and maturity bands", () => {
    expect(Object.values(DEFAULT_WEIGHTS).reduce((a, b) => a + b, 0)).toBe(100);
    expect([0, 39, 40, 59, 60, 74, 75, 89, 90, 100].map(levelOf)).toEqual([
      "CRITICAL",
      "CRITICAL",
      "DEVELOPING",
      "DEVELOPING",
      "ESTABLISHED",
      "ESTABLISHED",
      "ADVANCED",
      "ADVANCED",
      "EXCELLENCE",
      "EXCELLENCE",
    ]);
    expect(levelOf(null)).toBeNull();
  });

  it("scores lower-is-better figures on a straight line between stated thresholds", () => {
    expect(lowerIsBetter(new Decimal(1), 2, 10)).toBe(100);
    expect(lowerIsBetter(new Decimal(6), 2, 10)).toBe(50);
    expect(lowerIsBetter(new Decimal(12), 2, 10)).toBe(0);
    expect(lowerIsBetter(null, 2, 10)).toBeNull();
  });

  it("never turns missing evidence into a score", () => {
    const r = aggregate(all(null), DEFAULT_WEIGHTS, []);
    expect(r.overall).toBeNull();
    expect(r.evidence).toBe(0);
    expect(r.confidence).toBe("LOW");
    expect(r.dimensions.every((d) => d.score === null)).toBe(true);
  });

  it("weighs assessed dimensions, and withholds the overall score below half the evidence", () => {
    // Only food safety (20 %) and regulatory (15 %) assessed: 35 % of the weight.
    const some = all(null).map((x) =>
      x.key.startsWith("FS_") ? m(x.key, 80) : x.key.startsWith("REG_") ? m(x.key, 60) : x,
    );
    const thin = aggregate(some, DEFAULT_WEIGHTS, []);
    expect(thin.evidence).toBe(35);
    expect(thin.overall).toBeNull();
    expect(thin.dimensions.find((d) => d.dimension === "FOOD_SAFETY")?.score).toBe(80);
    // Every dimension backed: weighted mean of 80 (20 %), 60 (15 %), 100 elsewhere (65 %).
    const full = all(100).map((x) =>
      x.key.startsWith("FS_") ? m(x.key, 80) : x.key.startsWith("REG_") ? m(x.key, 60) : x,
    );
    const r = aggregate(full, DEFAULT_WEIGHTS, []);
    // One decimal: food safety at 81 instead of 80 moves the index by 0.2.
    const finer = full.map((x) => (x.key.startsWith("FS_") ? m(x.key, 81) : x));
    expect(aggregate(finer, DEFAULT_WEIGHTS, []).overall).toBe(90.2);
    expect(r).toMatchObject({
      evidence: 100,
      confidence: "HIGH",
      overall: 90,
      level: "EXCELLENCE",
    });
  });

  it("leaves out dimensions that do not apply", () => {
    const ms = all(100).map((x) => (x.key.startsWith("SC_") ? m(x.key, 0) : x));
    const counted = aggregate(ms, DEFAULT_WEIGHTS, []);
    const skipped = aggregate(ms, DEFAULT_WEIGHTS, ["SUPPLY_CHAIN"]);
    expect(counted.overall).toBe(85);
    expect(skipped.overall).toBe(100);
  });

  it("recommends the weakest measures first, then the heaviest gaps in evidence", () => {
    const ms = all(100).map((x) =>
      x.key === "SUS_WASTE_SHARE" ? m(x.key, 40) : x.key === "FS_AUDIT_SCORE" ? m(x.key, null) : x,
    );
    const recs = recommendations(aggregate(ms, DEFAULT_WEIGHTS, []));
    expect(recs.map((r) => [r.measure, r.kind, r.agent])).toEqual([
      ["SUS_WASTE_SHARE", "IMPROVE", "WASTE_EXPIRY"],
      ["FS_AUDIT_SCORE", "EVIDENCE", null],
    ]);
  });

  it("accepts weights that add up to 100 over the dimensions that apply", () => {
    const ok = settingsSchema.safeParse({ ...DEFAULT_WEIGHTS, foodCostTarget: "30" });
    expect(ok.success && ok.data.foodCostTarget).toBe(30);
    expect(settingsSchema.safeParse({ ...DEFAULT_WEIGHTS, DIGITAL: 10 }).success).toBe(false);
    const na = { ...DEFAULT_WEIGHTS, FOOD_SAFETY: 35, notApplicable: ["SUPPLY_CHAIN"] };
    expect(settingsSchema.safeParse(na).success).toBe(true);
  });
});
