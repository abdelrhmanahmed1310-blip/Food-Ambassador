import { Decimal, roundMoney, roundQuantity } from "@/lib/decimal";
import { conversionFactor, type ProductConversion, type UnitDef } from "@/modules/catalog/units";

/**
 * Cheaper substitutes for recipe ingredients (DECISIONS.md ADR-165). Pure:
 * the service loads the lines, the candidates and their costs first.
 *
 * A substitute is another product linked to the same generic library food
 * (ADR-136), so the same food with the same nutrient profile, from another
 * brand or supplier. It is only offered when:
 * - every allergen statement is the same as the product it replaces (no
 *   statement counts as UNKNOWN), so the dish's allergen label cannot change;
 * - each of the product's lines converts into the substitute's base unit;
 * - it has a cost, and the lines cost less with it at the same quantity.
 */

export interface SubstituteLine {
  /** Gross quantity (net ÷ (1 − waste)) in `uom`, and its cost now. */
  gross: Decimal;
  uom: UnitDef;
  cost: Decimal;
}

export interface SubstituteCandidate {
  id: string;
  base: UnitDef;
  conversions: readonly ProductConversion[];
  unitCost: Decimal;
  allergens: ReadonlyMap<string, string>;
}

/** Whether two products state the same thing about every allergen. */
export function sameAllergens(
  a: ReadonlyMap<string, string>,
  b: ReadonlyMap<string, string>,
): boolean {
  const codes = new Set([...a.keys(), ...b.keys()]);
  for (const c of codes) if ((a.get(c) ?? "UNKNOWN") !== (b.get(c) ?? "UNKNOWN")) return false;
  return true;
}

/** What the product's lines would cost with the candidate, or null when a line does not convert. */
export function costWith(
  lines: readonly SubstituteLine[],
  c: Pick<SubstituteCandidate, "base" | "conversions" | "unitCost">,
): Decimal | null {
  let total = new Decimal(0);
  for (const l of lines) {
    let factor: Decimal;
    try {
      factor = conversionFactor(l.uom, c.base, c.conversions);
    } catch {
      return null;
    }
    total = total.plus(roundMoney(roundQuantity(l.gross.times(factor)).times(c.unitCost)));
  }
  return total;
}

export type SubstituteOutcome =
  | { kind: "FOUND"; candidateId: string; before: Decimal; after: Decimal; saving: Decimal }
  | { kind: "ALLERGENS_DIFFER" }
  | { kind: "NONE" };

/**
 * The candidate that saves the most on the product's lines. ALLERGENS_DIFFER
 * when the only cheaper candidates state their allergens differently.
 */
export function bestSubstitute(
  lines: readonly SubstituteLine[],
  allergens: ReadonlyMap<string, string>,
  candidates: readonly SubstituteCandidate[],
): SubstituteOutcome {
  if (lines.length === 0) return { kind: "NONE" };
  const before = lines.reduce((sum, l) => sum.plus(l.cost), new Decimal(0));
  let best: SubstituteOutcome = { kind: "NONE" };
  let blocked = false;
  for (const c of candidates) {
    const after = costWith(lines, c);
    if (after === null || !after.lt(before)) continue;
    if (!sameAllergens(allergens, c.allergens)) {
      blocked = true;
      continue;
    }
    const saving = before.minus(after);
    if (best.kind !== "FOUND" || saving.gt(best.saving))
      best = { kind: "FOUND", candidateId: c.id, before, after, saving };
  }
  return best.kind === "FOUND" ? best : blocked ? { kind: "ALLERGENS_DIFFER" } : best;
}
