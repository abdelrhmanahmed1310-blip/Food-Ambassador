import { describe, expect, it } from "vitest";
import { Decimal } from "@/lib/decimal";
import { availabilityMove, unitsLeft } from "./sold-out-rules";

/** Rules of the sold-out agent (ADR-290). */

const m = (o: Record<string, number>) =>
  new Map(Object.entries(o).map(([k, v]) => [k, new Decimal(v)]));

describe("sold-out rules (ADR-290)", () => {
  it("counts the units the best warehouse can make, and what runs short", () => {
    // A burger: 1 bun and 0.15 kg of beef.
    const use = m({ bun: 1, beef: 0.15 });
    expect(unitsLeft(use, [m({ bun: 10, beef: 0.5 }), m({ bun: 2, beef: 3 })])).toEqual({
      units: 3,
      short: ["beef"],
    });
    expect(unitsLeft(use, [m({ bun: 0 })])).toEqual({ units: 0, short: ["bun", "beef"] });
    expect(unitsLeft(use, [])).toEqual({ units: 0, short: ["bun", "beef"] });
  });

  it("takes an item off below the minimum and back once enough can be made", () => {
    const limits = { minUnits: 2, backUnits: 5 };
    expect(availabilityMove(1, false, limits)).toBe("SOLD_OUT");
    expect(availabilityMove(2, false, limits)).toBeNull();
    expect(availabilityMove(4, true, limits)).toBeNull();
    expect(availabilityMove(5, true, limits)).toBe("BACK");
  });
});
