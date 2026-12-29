import { z } from "zod";
import { Decimal } from "@/lib/decimal";

/**
 * Food Business Health Index rules (DECISIONS.md ADR-315). Pure: the service
 * gathers each measure from the records, these turn them into scores.
 *
 * - A measure the records cannot support is NOT ASSESSED (score null), never
 *   counted as a pass or a zero.
 * - A dimension's score is the mean of its assessed measures; the overall
 *   score is the weighted mean of the assessed dimensions, published only when
 *   evidence covers at least half of the applicable weight.
 * - Critical failures are reported on their own and are never averaged away.
 */

export const DIMENSIONS = [
  "FOOD_SAFETY",
  "REGULATORY",
  "FINANCIAL",
  "SUPPLY_CHAIN",
  "OPERATIONS",
  "PEOPLE",
  "SUSTAINABILITY",
  "DIGITAL",
] as const;
export type Dimension = (typeof DIMENSIONS)[number];

/** The brief's initial weights, in percent; each organization may change them. */
export const DEFAULT_WEIGHTS: Record<Dimension, number> = {
  FOOD_SAFETY: 20,
  REGULATORY: 15,
  FINANCIAL: 15,
  SUPPLY_CHAIN: 15,
  OPERATIONS: 15,
  PEOPLE: 5,
  SUSTAINABILITY: 10,
  DIGITAL: 5,
};

export const MEASURES = {
  FS_COMPLIANCE: "FOOD_SAFETY",
  FS_CHECKLISTS_ON_TIME: "FOOD_SAFETY",
  FS_CAPA_ON_TIME: "FOOD_SAFETY",
  FS_AUDIT_SCORE: "FOOD_SAFETY",
  REG_REQUIREMENTS_VERIFIED: "REGULATORY",
  REG_DOCUMENTS_IN_REVIEW: "REGULATORY",
  FIN_FOOD_COST_VS_TARGET: "FINANCIAL",
  FIN_GROSS_MARGIN_TREND: "FINANCIAL",
  SC_DELIVERIES_ON_TIME: "SUPPLY_CHAIN",
  SC_SUPPLIER_DOCUMENTS_VALID: "SUPPLY_CHAIN",
  SC_SCARS_ON_TIME: "SUPPLY_CHAIN",
  OPS_USAGE_VARIANCE: "OPERATIONS",
  OPS_PROPOSALS_DECIDED: "OPERATIONS",
  PEOPLE_TRAINING: "PEOPLE",
  PEOPLE_DOCUMENTS_VALID: "PEOPLE",
  SUS_WASTE_SHARE: "SUSTAINABILITY",
  DIG_GO_LIVE: "DIGITAL",
} as const satisfies Record<string, Dimension>;
export type MeasureKey = keyof typeof MEASURES;
export const MEASURE_KEYS = Object.keys(MEASURES) as MeasureKey[];

export type Provenance = "ACTUAL" | "CALCULATED";

export interface Measure {
  key: MeasureKey;
  /** 0–100, or null when the records cannot support it. */
  score: number | null;
  /** The figure behind the score, as shown ("87 %", "12 of 14"); null when not assessed. */
  figure: string | null;
  /** Why it was not assessed (a message key below healthIndex.missing). */
  missing?: string;
  provenance: Provenance;
  /** Page below /o/<slug> with the records. */
  link: string;
  /** Days looked back over, where it has a period. */
  days?: number;
}

export const ALERT_KEYS = [
  "CRITICAL_NCS",
  "AUDIT_KNOCKOUT",
  "AUDIT_CRITICAL_FINDINGS",
  "LAB_OUT_OF_SPEC",
] as const;
export type AlertKey = (typeof ALERT_KEYS)[number];
export interface Alert {
  key: AlertKey;
  count: number;
  dimension: Dimension;
  link: string;
}

export const LEVELS = ["CRITICAL", "DEVELOPING", "ESTABLISHED", "ADVANCED", "EXCELLENCE"] as const;
export type Level = (typeof LEVELS)[number];

/** The brief's maturity bands: 0–39, 40–59, 60–74, 75–89, 90–100. */
export function levelOf(score: number | null): Level | null {
  if (score === null) return null;
  if (score >= 90) return "EXCELLENCE";
  if (score >= 75) return "ADVANCED";
  if (score >= 60) return "ESTABLISHED";
  if (score >= 40) return "DEVELOPING";
  return "CRITICAL";
}

const round = (d: Decimal) => d.toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();

/** good / counted as a whole percent; null when nothing was counted. */
export function shareScore(good: number, counted: number): number | null {
  if (counted <= 0) return null;
  return round(new Decimal(good).div(counted).times(100));
}

/**
 * Lower is better: 100 at or below `good`, 0 at or above `poor`, a straight
 * line between. The thresholds are this index's stated defaults, shown with
 * the methodology; they are not industry benchmarks.
 */
export function lowerIsBetter(value: Decimal | null, good: number, poor: number): number | null {
  if (value === null) return null;
  if (value.lte(good)) return 100;
  if (value.gte(poor)) return 0;
  return round(
    new Decimal(poor)
      .minus(value)
      .div(poor - good)
      .times(100),
  );
}

/** Default thresholds for the lower-is-better measures, in percent points. */
export const THRESHOLDS = {
  /** Waste as a share of net sales. */
  WASTE_SHARE: { good: 2, poor: 10 },
  /** Usage variance, either way. */
  USAGE_VARIANCE: { good: 2, poor: 15 },
  /** Points of food cost above the organization's own target. */
  FOOD_COST_OVER_TARGET: { good: 0, poor: 10 },
  /** Points of gross margin lost against the previous period. */
  MARGIN_DROP: { good: 0, poor: 5 },
} as const;

export const settingsSchema = z
  .object(
    Object.fromEntries(
      DIMENSIONS.map((d) => [d, z.coerce.number().int().min(0).max(100)]),
    ) as Record<Dimension, z.ZodCoercedNumber<unknown>>,
  )
  .extend({
    notApplicable: z.array(z.enum(DIMENSIONS)).default([]),
    foodCostTarget: z
      .union([z.literal(""), z.coerce.number().gt(0).lt(100)])
      .optional()
      .transform((v) => (v === "" || v === undefined ? null : v)),
  })
  .superRefine((v, c) => {
    const total = DIMENSIONS.filter((d) => !v.notApplicable.includes(d)).reduce(
      (n, d) => n + (v[d] as number),
      0,
    );
    if (total !== 100)
      c.addIssue({ code: "custom", path: ["FOOD_SAFETY"], message: "weightsNotHundred" });
  });

export interface DimensionResult {
  dimension: Dimension;
  weight: number;
  applicable: boolean;
  score: number | null;
  level: Level | null;
  /** Measures assessed / measures, as a percent. */
  evidence: number;
  measures: Measure[];
}

/** Measures become dimensions, dimensions the index. */
export function aggregate(
  measures: readonly Measure[],
  weights: Record<Dimension, number>,
  notApplicable: readonly Dimension[],
) {
  const dims: DimensionResult[] = DIMENSIONS.map((d) => {
    const ms = measures.filter((m) => MEASURES[m.key] === d);
    const assessed = ms.filter((m) => m.score !== null);
    const score = assessed.length
      ? round(assessed.reduce((n, m) => n.plus(m.score!), new Decimal(0)).div(assessed.length))
      : null;
    return {
      dimension: d,
      weight: weights[d],
      applicable: !notApplicable.includes(d),
      score,
      level: levelOf(score),
      evidence: shareScore(assessed.length, ms.length) ?? 0,
      measures: ms,
    };
  });
  const counted = dims.filter((d) => d.applicable && d.weight > 0);
  const totalWeight = counted.reduce((n, d) => n + d.weight, 0);
  // Evidence completeness: the applicable weight backed by assessed measures.
  const evidence = totalWeight
    ? round(
        counted
          .reduce((n, d) => n.plus(new Decimal(d.weight).times(d.evidence)), new Decimal(0))
          .div(totalWeight),
      )
    : 0;
  const scored = counted.filter((d) => d.score !== null);
  const scoredWeight = scored.reduce((n, d) => n + d.weight, 0);
  // The overall score keeps one decimal (78.6), so small improvements show.
  const raw = scoredWeight
    ? scored
        .reduce((n, d) => n.plus(new Decimal(d.weight).times(d.score!)), new Decimal(0))
        .div(scoredWeight)
        .toDecimalPlaces(1, Decimal.ROUND_HALF_UP)
        .toNumber()
    : null;
  // Too little evidence: no overall score rather than one built on gaps.
  const overall = evidence >= 50 ? raw : null;
  const confidence: "HIGH" | "MEDIUM" | "LOW" =
    evidence >= 80 ? "HIGH" : evidence >= 50 ? "MEDIUM" : "LOW";
  return { overall, level: levelOf(overall), evidence, confidence, dimensions: dims };
}

/** Agent that works on a measure, where one exists (assigned, not switched on). */
export const AGENT_FOR: Partial<Record<MeasureKey, string>> = {
  FS_COMPLIANCE: "FOOD_SAFETY",
  FS_CHECKLISTS_ON_TIME: "FOOD_SAFETY",
  FS_CAPA_ON_TIME: "FOOD_SAFETY",
  FIN_FOOD_COST_VS_TARGET: "MENU_MARGIN",
  FIN_GROSS_MARGIN_TREND: "MENU_MARGIN",
  SC_DELIVERIES_ON_TIME: "SUPPLIER_DELIVERY",
  OPS_USAGE_VARIANCE: "USAGE_VARIANCE",
  PEOPLE_DOCUMENTS_VALID: "PEOPLE_COMPLIANCE",
  SUS_WASTE_SHARE: "WASTE_EXPIRY",
  DIG_GO_LIVE: "GO_LIVE",
};

/**
 * What to work on: assessed measures under 75 first (lowest first, heaviest
 * dimension first on ties), then the heaviest measures with no evidence yet.
 */
export function recommendations(result: ReturnType<typeof aggregate>, max = 8) {
  const items = result.dimensions
    .filter((d) => d.applicable && d.weight > 0)
    .flatMap((d) =>
      d.measures.map((m) => ({ measure: m, dimension: d.dimension, weight: d.weight })),
    );
  const weak = items
    .filter((i) => i.measure.score !== null && i.measure.score < 75)
    .sort((a, b) => a.measure.score! - b.measure.score! || b.weight - a.weight);
  const unknown = items.filter((i) => i.measure.score === null).sort((a, b) => b.weight - a.weight);
  return [...weak, ...unknown].slice(0, max).map((i) => ({
    measure: i.measure.key,
    dimension: i.dimension,
    kind: i.measure.score === null ? ("EVIDENCE" as const) : ("IMPROVE" as const),
    score: i.measure.score,
    link: i.measure.link,
    agent: AGENT_FOR[i.measure.key] ?? null,
  }));
}
