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
  // Compliance actions on track (ADR-317).
  REG_ACTIONS_ON_TIME: "REGULATORY",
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
  // The self-assessment of each dimension (ADR-316): one measure each.
  SELF_FOOD_SAFETY: "FOOD_SAFETY",
  SELF_REGULATORY: "REGULATORY",
  SELF_FINANCIAL: "FINANCIAL",
  SELF_SUPPLY_CHAIN: "SUPPLY_CHAIN",
  SELF_OPERATIONS: "OPERATIONS",
  SELF_PEOPLE: "PEOPLE",
  SELF_SUSTAINABILITY: "SUSTAINABILITY",
  SELF_DIGITAL: "DIGITAL",
} as const satisfies Record<string, Dimension>;
export type MeasureKey = keyof typeof MEASURES;
export const MEASURE_KEYS = Object.keys(MEASURES) as MeasureKey[];

/** SELF_ASSESSED: what the organization says of itself (ADR-316), not measured. */
export type Provenance = "ACTUAL" | "CALCULATED" | "SELF_ASSESSED";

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
  /** Mean of the measures from records, and of the self-assessment (ADR-316), apart. */
  measured: number | null;
  selfAssessed: number | null;
  /** The self-assessment is well above what the records show. */
  claimGap: boolean;
  measures: Measure[];
}

/** Points by which a self-assessment may exceed the records before it is flagged. */
export const CLAIM_GAP_POINTS = 25;

const meanOf = (ms: readonly Measure[]) => {
  const a = ms.filter((m) => m.score !== null);
  return a.length
    ? round(a.reduce((n, m) => n.plus(m.score!), new Decimal(0)).div(a.length))
    : null;
};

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
    const measured = meanOf(ms.filter((m) => m.provenance !== "SELF_ASSESSED"));
    const selfAssessed = meanOf(ms.filter((m) => m.provenance === "SELF_ASSESSED"));
    return {
      dimension: d,
      weight: weights[d],
      applicable: !notApplicable.includes(d),
      score,
      level: levelOf(score),
      evidence: shareScore(assessed.length, ms.length) ?? 0,
      measured,
      selfAssessed,
      claimGap:
        measured !== null && selfAssessed !== null && selfAssessed - measured >= CLAIM_GAP_POINTS,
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
  // How much of the evidence is the organization's own say-so (ADR-316).
  const assessedWeight = (d: DimensionResult, self: boolean) => {
    const ms = d.measures.filter(
      (m) => m.score !== null && (m.provenance === "SELF_ASSESSED") === self,
    );
    return d.measures.length
      ? new Decimal(d.weight).times(ms.length).div(d.measures.length)
      : new Decimal(0);
  };
  const selfW = counted.reduce((n, d) => n.plus(assessedWeight(d, true)), new Decimal(0));
  const allW = counted.reduce(
    (n, d) => n.plus(assessedWeight(d, true)).plus(assessedWeight(d, false)),
    new Decimal(0),
  );
  const selfShare = allW.isZero() ? 0 : round(selfW.div(allW).times(100));
  // High confidence needs most of the evidence to come from records.
  const confidence: "HIGH" | "MEDIUM" | "LOW" =
    evidence >= 80 && selfShare <= 50 ? "HIGH" : evidence >= 50 ? "MEDIUM" : "LOW";
  return { overall, level: levelOf(overall), evidence, selfShare, confidence, dimensions: dims };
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
export function recommendations(
  result: ReturnType<typeof aggregate>,
  practices: ReadonlyArray<{ question: QuestionKey; level: number }> = [],
  max = 8,
) {
  const applicable = result.dimensions.filter((d) => d.applicable && d.weight > 0);
  // Practices answered as missing or only started (ADR-316), as their score.
  const weakPractices = practices
    .filter((p) => p.level <= 1)
    .map((p) => {
      const dim = applicable.find((d) => d.dimension === QUESTIONS[p.question]);
      return dim ? { question: p.question, score: p.level * 25, dim } : null;
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)
    .map((x) => ({
      measure: null,
      question: x.question,
      dimension: x.dim.dimension,
      kind: "PRACTICE" as const,
      score: x.score,
      weight: x.dim.weight,
      link: "health-index/assessment",
      agent: null,
    }));
  // A dimension with no self-assessment yet: one invitation, not a line per question.
  const unassessed = applicable
    .filter((d) => d.measures.some((m) => m.provenance === "SELF_ASSESSED" && m.score === null))
    .map((d) => ({
      measure: null,
      question: null,
      dimension: d.dimension,
      kind: "ASSESS" as const,
      score: null,
      weight: d.weight,
      link: "health-index/assessment",
      agent: null,
    }));
  const items = applicable.flatMap((d) =>
    d.measures
      .filter((m) => m.provenance !== "SELF_ASSESSED")
      .map((m) => ({ measure: m, dimension: d.dimension, weight: d.weight })),
  );
  const weak = items
    .filter((i) => i.measure.score !== null && i.measure.score < 75)
    .sort((a, b) => a.measure.score! - b.measure.score! || b.weight - a.weight);
  const unknown = items.filter((i) => i.measure.score === null).sort((a, b) => b.weight - a.weight);
  const fromMeasures = (list: typeof items) =>
    list.map((i) => ({
      measure: i.measure.key,
      question: null,
      dimension: i.dimension,
      kind: i.measure.score === null ? ("EVIDENCE" as const) : ("IMPROVE" as const),
      score: i.measure.score,
      weight: i.weight,
      link: i.measure.link,
      agent: AGENT_FOR[i.measure.key] ?? null,
    }));
  // Weak things first, measured or practised, lowest score then heaviest dimension.
  const weakAll = [...fromMeasures(weak), ...weakPractices].sort(
    (a, b) => a.score! - b.score! || b.weight - a.weight,
  );
  const gaps = [...fromMeasures(unknown), ...unassessed].sort((a, b) => b.weight - a.weight);
  return [...weakAll, ...gaps].slice(0, max).map((r) => ({
    measure: r.measure,
    question: r.question,
    dimension: r.dimension,
    kind: r.kind,
    score: r.score,
    link: r.link,
    agent: r.agent,
  }));
}

// ─── Self-assessment (ADR-316) ───

/**
 * Good-practice questions, four per dimension. They describe management
 * practices, not legal requirements: the page says so, and a regulatory
 * obligation belongs in the requirements library (ADR-310) with its source.
 */
export const QUESTIONS = {
  FS_HACCP_PLAN: "FOOD_SAFETY",
  FS_RECALL_TESTED: "FOOD_SAFETY",
  FS_ALLERGEN_CONTROLS: "FOOD_SAFETY",
  FS_CLEANING_PEST: "FOOD_SAFETY",
  REG_LICENCES_TRACKED: "REGULATORY",
  REG_CHANGES_FOLLOWED: "REGULATORY",
  REG_LABELS_REVIEWED: "REGULATORY",
  REG_INSPECTIONS_CLOSED: "REGULATORY",
  FIN_RECIPES_COSTED: "FINANCIAL",
  FIN_BUDGET_REVIEWED: "FINANCIAL",
  FIN_PRICES_REVIEWED: "FINANCIAL",
  FIN_CASH_FORECAST: "FINANCIAL",
  SC_SUPPLIERS_APPROVED: "SUPPLY_CHAIN",
  SC_SUPPLIERS_REVIEWED: "SUPPLY_CHAIN",
  SC_PAR_LEVELS: "SUPPLY_CHAIN",
  SC_BACKUP_SUPPLIERS: "SUPPLY_CHAIN",
  OPS_SOPS: "OPERATIONS",
  OPS_KPIS_REVIEWED: "OPERATIONS",
  OPS_MAINTENANCE: "OPERATIONS",
  OPS_ROOT_CAUSES: "OPERATIONS",
  PEOPLE_INDUCTION: "PEOPLE",
  PEOPLE_COMPETENCY: "PEOPLE",
  PEOPLE_ROLES: "PEOPLE",
  PEOPLE_FEEDBACK: "PEOPLE",
  SUS_WASTE_MEASURED: "SUSTAINABILITY",
  SUS_TARGETS: "SUSTAINABILITY",
  SUS_SURPLUS: "SUSTAINABILITY",
  SUS_ENERGY_WATER: "SUSTAINABILITY",
  DIG_DIGITAL_RECORDS: "DIGITAL",
  DIG_CONNECTED_SYSTEMS: "DIGITAL",
  DIG_DATA_DECISIONS: "DIGITAL",
  DIG_ACCESS_CONTROL: "DIGITAL",
} as const satisfies Record<string, Dimension>;
export type QuestionKey = keyof typeof QUESTIONS;
export const QUESTION_KEYS = Object.keys(QUESTIONS) as QuestionKey[];
/** Bump when the questions change, so answers can be read against their wording. */
export const QUESTIONS_VERSION = 1;

/** 0 not in place, 1 started, 2 partly in place, 3 in place, 4 in place and reviewed. */
export const PRACTICE_LEVELS = [0, 1, 2, 3, 4] as const;
/** Answers older than this no longer count: the practice must be assessed again. */
export const ANSWER_VALID_DAYS = 365;

export interface Answer {
  question: QuestionKey;
  /** null: does not apply to this business. */
  level: number | null;
  answeredAt: Date;
}

/** A dimension's self-assessment as a measure: the mean level, as 0–100. */
export function selfAssessmentMeasure(
  dimension: Dimension,
  answers: readonly Answer[],
  now: Date = new Date(),
): Measure {
  const key = `SELF_${dimension}` as MeasureKey;
  const cutoff = now.getTime() - ANSWER_VALID_DAYS * 86_400_000;
  const mine = answers.filter((a) => QUESTIONS[a.question] === dimension);
  const current = mine.filter((a) => a.answeredAt.getTime() >= cutoff);
  const counted = current.filter((a): a is Answer & { level: number } => a.level !== null);
  const total = QUESTION_KEYS.filter((q) => QUESTIONS[q] === dimension).length;
  const base = { key, provenance: "SELF_ASSESSED" as const, link: "health-index/assessment" };
  if (counted.length === 0)
    return {
      ...base,
      score: null,
      figure: null,
      missing:
        mine.length > current.length
          ? "answersExpired"
          : current.length
            ? "allNotApplicable"
            : "notAnswered",
    };
  const sum = counted.reduce((n, a) => n + a.level, 0);
  return {
    ...base,
    score: round(new Decimal(sum).div(counted.length).times(25)),
    figure: `${new Decimal(sum).div(counted.length).toDecimalPlaces(1).toFixed(1)} / 4 · ${current.length} / ${total}`,
  };
}

export const answersSchema = z.object(
  Object.fromEntries(
    QUESTION_KEYS.map((q) => [
      q,
      z.union([z.literal(""), z.literal("NA"), z.enum(["0", "1", "2", "3", "4"])]).optional(),
    ]),
  ) as Record<
    QuestionKey,
    z.ZodOptional<
      z.ZodUnion<
        [
          z.ZodLiteral<"">,
          z.ZodLiteral<"NA">,
          z.ZodEnum<{ "0": "0"; "1": "1"; "2": "2"; "3": "3"; "4": "4" }>,
        ]
      >
    >
  >,
);
