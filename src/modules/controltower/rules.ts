import { Decimal } from "@/lib/decimal";

/**
 * AI Control Tower rules (DECISIONS.md ADR-300). Every figure says where it
 * comes from: ACTUAL is counted from records, CALCULATED is derived from
 * records (a score, a ratio, a value at cost). Missing data is null, shown as
 * "no data", never as 100 % or zero.
 */
export const PROVENANCES = ["ACTUAL", "CALCULATED"] as const;
export type Provenance = (typeof PROVENANCES)[number];

export const TILE_KEYS = [
  "FOOD_SAFETY_SCORE",
  "RECORDS_IN_SPEC",
  "CHECKLISTS_ON_TIME",
  "OPEN_NCS",
  "CRITICAL_NCS",
  "OVERDUE_CAPA",
  "PAST_TARGET",
  "AUDIT_SCORE",
  "AUDITS_OVERDUE",
  "AUDIT_CRITICAL_FINDINGS",
  "LAB_OUT_OF_SPEC",
  "OPEN_COMPLAINTS",
  "SCARS_OVERDUE",
  "REQUIREMENTS_TO_VERIFY",
  "TRAINING_COMPLIANCE",
  "EXPIRING_STOCK",
  "FOOD_COST",
  "WASTE_SHARE",
  "USAGE_VARIANCE",
  "AGENT_PROPOSALS_WAITING",
] as const;
export type TileKey = (typeof TILE_KEYS)[number];

export type Unit = "PERCENT" | "COUNT" | "MONEY";
export type Band = "GOOD" | "FAIR" | "POOR" | "NONE";

export interface Tile {
  key: TileKey;
  unit: Unit;
  /** Decimal as a string, or null when there is no data to compute it from. */
  value: string | null;
  currency?: string;
  provenance: Provenance;
  band: Band;
  /** Page below /o/<slug> with the records behind the figure. */
  link: string;
  /** Days the figure looks back over, where it has a period. */
  days?: number;
}

/** passed / counted as a whole percent; null when nothing was counted. */
export function share(passed: number, counted: number): number | null {
  if (counted <= 0) return null;
  return new Decimal(passed)
    .div(counted)
    .times(100)
    .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
    .toNumber();
}

/** Mean of the scores that exist, rounded; null when none does. */
export function meanScore(scores: ReadonlyArray<number | null>): number | null {
  const s = scores.filter((x): x is number => x !== null);
  if (s.length === 0) return null;
  return new Decimal(s.reduce((a, b) => a + b, 0))
    .div(s.length)
    .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
    .toNumber();
}

/** Higher is better: 90 + good, 75–89 fair, below fair poor (as the compliance score, ADR-100). */
export function scoreBand(value: number | null): Band {
  if (value === null) return "NONE";
  return value >= 90 ? "GOOD" : value >= 75 ? "FAIR" : "POOR";
}

/** A count of things that should be zero: none is good; critical ones are poor at once. */
export function countBand(count: number, critical = false): Band {
  if (count === 0) return "GOOD";
  return critical ? "POOR" : "FAIR";
}

/** A ratio (0.31) as a percent string with one decimal ("31.0"); null stays null. */
export function ratioPercent(r: Decimal | null): string | null {
  return r === null ? null : r.times(100).toDecimalPlaces(1, Decimal.ROUND_HALF_UP).toFixed(1);
}

/** Order for the tiles: poor first, then fair, good, and no data last; stable otherwise. */
export function byConcern(tiles: readonly Tile[]): Tile[] {
  const rank: Record<Band, number> = { POOR: 0, FAIR: 1, GOOD: 2, NONE: 3 };
  return tiles
    .map((t, i) => ({ t, i }))
    .sort((a, b) => rank[a.t.band] - rank[b.t.band] || a.i - b.i)
    .map((x) => x.t);
}
