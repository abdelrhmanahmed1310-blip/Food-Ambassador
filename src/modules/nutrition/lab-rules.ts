import { Decimal } from "@/lib/decimal";
import { NUTRIENTS, type Nutrient } from "./rules";

/**
 * Lab-measured nutrition (DECISIONS.md ADR-312). A laboratory's results become
 * a product's nutrition values only as reported: per 100 g or 100 ml, in
 * grams (or milligrams, converted exactly), kcal or kJ. No value is derived
 * from another, and nothing is judged against a tolerance the organization
 * has not recorded.
 */

/** The factor that turns a reported unit into the profile's unit, or null when it cannot. */
export function unitFactor(nutrient: Nutrient, unit: string | null): Decimal | null {
  const u = (unit ?? "").trim().toLowerCase().replace(/\s+/g, "");
  if (nutrient === "energyKcal") return /^kcal(\/100(g|ml))?$/.test(u) ? new Decimal(1) : null;
  if (nutrient === "energyKj") return /^kj(\/100(g|ml))?$/.test(u) ? new Decimal(1) : null;
  if (/^g(\/100(g|ml))?$/.test(u)) return new Decimal(1);
  if (/^mg(\/100(g|ml))?$/.test(u)) return new Decimal("0.001");
  return null;
}

export interface LabNutrientResult {
  parameter: string;
  nutrient: string | null;
  value: { toString(): string } | null;
  unit: string | null;
}

export type LabProblem = { parameter: string; reason: "NO_VALUE" | "UNIT" | "DUPLICATE" };

/** The nutrient values a sample's results give, and the results that cannot be used. */
export function valuesFromResults(results: LabNutrientResult[]) {
  const values: Partial<Record<Nutrient, string>> = {};
  const problems: LabProblem[] = [];
  for (const r of results) {
    if (!r.nutrient || !(NUTRIENTS as readonly string[]).includes(r.nutrient)) continue;
    const n = r.nutrient as Nutrient;
    if (r.value === null) {
      problems.push({ parameter: r.parameter, reason: "NO_VALUE" });
      continue;
    }
    const factor = unitFactor(n, r.unit);
    if (!factor) {
      problems.push({ parameter: r.parameter, reason: "UNIT" });
      continue;
    }
    if (values[n] !== undefined) {
      problems.push({ parameter: r.parameter, reason: "DUPLICATE" });
      continue;
    }
    values[n] = new Decimal(r.value.toString()).mul(factor).toFixed();
  }
  return { values, problems };
}

export interface ComparisonRow {
  nutrient: Nutrient;
  calculated: string | null;
  measured: string;
  /** measured − calculated. */
  difference: string | null;
  /** The difference as a percentage of the calculated value, when it is not zero. */
  percent: string | null;
}

/** Calculated per-100 values next to measured ones, for each nutrient the lab measured. */
export function compareNutrition(
  calculated: Record<Nutrient, Decimal | null> | null,
  measured: Partial<Record<Nutrient, string>>,
): ComparisonRow[] {
  return NUTRIENTS.filter((n) => measured[n] !== undefined).map((n) => {
    const m = new Decimal(measured[n] as string);
    const c = calculated?.[n] ?? null;
    const diff = c === null ? null : m.minus(c);
    return {
      nutrient: n,
      calculated: c === null ? null : c.toDecimalPlaces(2).toFixed(),
      measured: m.toFixed(),
      difference: diff === null ? null : diff.toDecimalPlaces(2).toFixed(),
      percent:
        diff === null || c === null || c.isZero()
          ? null
          : diff.div(c).mul(100).toDecimalPlaces(1).toFixed(),
    };
  });
}
