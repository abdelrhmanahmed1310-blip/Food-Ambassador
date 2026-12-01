import { describe, expect, it } from "vitest";
import { Decimal } from "@/lib/decimal";
import type { UnitDef } from "@/modules/catalog/units";
import {
  bestSubstitute,
  costWith,
  sameAllergens,
  type SubstituteCandidate,
} from "./substitute-rules";

/** Cheaper same-food substitutes (ADR-165). */

const kg: UnitDef = { id: "kg", code: "kg", dimension: "MASS", factorToBase: "1000" } as UnitDef;
const g: UnitDef = { id: "g", code: "g", dimension: "MASS", factorToBase: "1" } as UnitDef;
const each: UnitDef = { id: "ea", code: "each", dimension: "COUNT", factorToBase: "1" } as UnitDef;
const d = (v: string) => new Decimal(v);
const none = new Map<string, string>();
const candidate = (
  id: string,
  unitCost: string,
  allergens: ReadonlyMap<string, string> = none,
  base: UnitDef = kg,
): SubstituteCandidate => ({ id, base, conversions: [], unitCost: d(unitCost), allergens });
// 500 g of tomato at 20 a kg.
const lines = [{ gross: d("500"), uom: g, cost: d("10") }];

describe("sameAllergens", () => {
  it("treats a missing statement as unknown and needs every statement to match", () => {
    expect(sameAllergens(new Map(), new Map())).toBe(true);
    expect(sameAllergens(new Map([["MILK", "UNKNOWN"]]), new Map())).toBe(true);
    expect(sameAllergens(new Map([["MILK", "FREE_FROM"]]), new Map())).toBe(false);
    expect(sameAllergens(new Map([["MILK", "CONTAINS"]]), new Map([["MILK", "MAY_CONTAIN"]]))).toBe(
      false,
    );
  });
});

describe("costWith", () => {
  it("costs the same quantity in the candidate's base unit, or null when it does not convert", () => {
    expect(costWith(lines, candidate("B", "12"))!.toFixed(2)).toBe("6.00");
    expect(costWith(lines, candidate("E", "1", none, each))).toBeNull();
  });
});

describe("bestSubstitute", () => {
  it("picks the candidate that saves the most, with the same allergen statements", () => {
    const r = bestSubstitute(lines, none, [
      candidate("B", "12"),
      candidate("C", "8"),
      candidate("D", "25"),
    ]);
    expect(r).toMatchObject({ kind: "FOUND", candidateId: "C" });
    if (r.kind === "FOUND")
      expect([r.before, r.after, r.saving].map((x) => x.toFixed(2))).toEqual([
        "10.00",
        "4.00",
        "6.00",
      ]);
  });
  it("never offers a cheaper product whose allergens differ, and says so", () => {
    const celery = new Map([["CELERY", "MAY_CONTAIN"]]);
    expect(
      bestSubstitute(lines, none, [candidate("B", "12"), candidate("C", "8", celery)]),
    ).toMatchObject({ kind: "FOUND", candidateId: "B" });
    expect(bestSubstitute(lines, none, [candidate("C", "8", celery)])).toEqual({
      kind: "ALLERGENS_DIFFER",
    });
  });
  it("offers nothing that costs the same or more, or does not convert", () => {
    expect(
      bestSubstitute(lines, none, [candidate("D", "20"), candidate("E", "1", none, each)]),
    ).toEqual({ kind: "NONE" });
    expect(bestSubstitute([], none, [candidate("B", "1")])).toEqual({ kind: "NONE" });
  });
});
