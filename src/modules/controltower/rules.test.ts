import { describe, expect, it } from "vitest";
import { Decimal } from "@/lib/decimal";
import {
  byConcern,
  countBand,
  meanScore,
  ratioPercent,
  scoreBand,
  share,
  type Tile,
} from "./rules";

describe("control tower rules", () => {
  it("shares are whole percents, and nothing counted is no data", () => {
    expect(share(9, 10)).toBe(90);
    expect(share(2, 3)).toBe(67);
    expect(share(0, 0)).toBeNull();
  });

  it("averages only the scores that exist", () => {
    expect(meanScore([80, null, 91])).toBe(86);
    expect(meanScore([null, null])).toBeNull();
    expect(meanScore([])).toBeNull();
  });

  it("bands scores and counts", () => {
    expect(scoreBand(95)).toBe("GOOD");
    expect(scoreBand(80)).toBe("FAIR");
    expect(scoreBand(60)).toBe("POOR");
    expect(scoreBand(null)).toBe("NONE");
    expect(countBand(0)).toBe("GOOD");
    expect(countBand(3)).toBe("FAIR");
    expect(countBand(1, true)).toBe("POOR");
  });

  it("turns a ratio into a percent with one decimal", () => {
    expect(ratioPercent(new Decimal("0.31234"))).toBe("31.2");
    expect(ratioPercent(null)).toBeNull();
  });

  it("puts the worst tiles first and no data last", () => {
    const tile = (key: Tile["key"], band: Tile["band"]): Tile => ({
      key,
      band,
      unit: "COUNT",
      value: "0",
      provenance: "ACTUAL",
      link: "x",
    });
    const order = byConcern([
      tile("FOOD_COST", "NONE"),
      tile("OPEN_NCS", "FAIR"),
      tile("OPEN_COMPLAINTS", "GOOD"),
      tile("CRITICAL_NCS", "POOR"),
      tile("AUDITS_OVERDUE", "FAIR"),
    ]).map((t) => t.key);
    expect(order).toEqual([
      "CRITICAL_NCS",
      "OPEN_NCS",
      "AUDITS_OVERDUE",
      "OPEN_COMPLAINTS",
      "FOOD_COST",
    ]);
  });
});
