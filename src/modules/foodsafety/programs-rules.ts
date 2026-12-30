import { z } from "zod";
import { isCalendarDate } from "@/lib/dates";
import { Decimal, DECIMAL_PATTERN } from "@/lib/decimal";
import { optionalText, requiredText } from "@/modules/shared/schemas";

/**
 * Food safety programs (DECISIONS.md ADR-318 to ADR-320): product
 * specifications, pest control monitoring, and food fraud and food defense
 * assessments. Pure rules. Every limit, threat and finding is the
 * organization's own; nothing here says what a standard requires.
 */

const optionalDecimal = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v ? v : null))
  .refine((v) => v === null || DECIMAL_PATTERN.test(v), { error: "invalidNumber" });

const optionalPositiveInt = z
  .union([z.literal(""), z.coerce.number().int().positive().max(36500)])
  .optional()
  .transform((v) => (v === "" || v === undefined ? null : v));

// ─── Product specifications (ADR-318) ───

export const SPEC_CATEGORIES = [
  "MICRO",
  "CHEMICAL",
  "PHYSICAL",
  "SENSORY",
  "NUTRITION",
  "OTHER",
] as const;
export const SHELF_LIFE_BASES = ["VALIDATED", "SUPPLIER", "ESTIMATED"] as const;

export const specSchema = z
  .object({
    description: optionalText(2000),
    storage: optionalText(500),
    packaging: optionalText(500),
    allergenStatement: optionalText(1000),
    shelfLifeDays: optionalPositiveInt,
    shelfLifeBasis: z
      .union([z.literal(""), z.enum(SHELF_LIFE_BASES)])
      .optional()
      .transform((v) => v || null),
    shelfLifeEvidence: optionalText(1000),
  })
  .superRefine((v, c) => {
    // A shelf life says how it was set; a validated one says by what.
    if (v.shelfLifeDays !== null && !v.shelfLifeBasis)
      c.addIssue({ code: "custom", path: ["shelfLifeBasis"], message: "shelfLifeBasisRequired" });
    if (v.shelfLifeBasis === "VALIDATED" && !v.shelfLifeEvidence)
      c.addIssue({
        code: "custom",
        path: ["shelfLifeEvidence"],
        message: "shelfLifeEvidenceRequired",
      });
  });

export const parameterSchema = z
  .object({
    category: z.enum(SPEC_CATEGORIES, { error: "invalidOption" }),
    name: requiredText(120),
    unit: optionalText(30),
    minValue: optionalDecimal,
    maxValue: optionalDecimal,
    target: optionalText(200),
    method: optionalText(200),
  })
  .superRefine((v, c) => {
    if (v.minValue === null && v.maxValue === null && !v.target)
      c.addIssue({ code: "custom", path: ["target"], message: "specLimitRequired" });
    if (v.minValue !== null && v.maxValue !== null && new Decimal(v.minValue).gt(v.maxValue))
      c.addIssue({ code: "custom", path: ["maxValue"], message: "minAboveMax" });
  });

export const approvalSchema = z.object({ note: requiredText(1000) });

// ─── Pest control monitoring (ADR-319) ───

export const DEVICE_KINDS = [
  "BAIT_STATION",
  "RODENT_TRAP",
  "INSECT_LIGHT",
  "GLUE_BOARD",
  "PHEROMONE_TRAP",
  "OTHER",
] as const;
export const ACTIVITY_LEVELS = ["NONE", "LOW", "MEDIUM", "HIGH"] as const;
export const PESTS = [
  "RODENT",
  "COCKROACH",
  "FLY",
  "STORED_PRODUCT_INSECT",
  "BIRD",
  "OTHER",
] as const;

export const deviceSchema = z.object({
  branchId: z.string().trim().min(1, { error: "required" }),
  code: z
    .string()
    .trim()
    .toUpperCase()
    .refine((v) => /^[A-Z0-9][A-Z0-9._-]{0,29}$/.test(v), { error: "invalidCode" }),
  kind: z.enum(DEVICE_KINDS, { error: "invalidOption" }),
  location: requiredText(200),
  checkEveryDays: z.coerce.number().int().min(1).max(366),
});

export const checkSchema = z
  .object({
    branchId: z
      .string()
      .trim()
      .optional()
      .transform((v) => v || null),
    deviceId: z
      .string()
      .trim()
      .optional()
      .transform((v) => v || null),
    checkedOn: z.string().trim().refine(isCalendarDate, { error: "invalidDate" }),
    activity: z.enum(ACTIVITY_LEVELS, { error: "invalidOption" }),
    pest: z
      .union([z.literal(""), z.enum(PESTS)])
      .optional()
      .transform((v) => v || null),
    note: optionalText(1000),
    byContractor: z
      .union([z.literal("on"), z.literal("true"), z.literal(""), z.boolean()])
      .optional()
      .transform((v) => v === "on" || v === "true" || v === true),
  })
  .superRefine((v, c) => {
    if (!v.deviceId && !v.branchId)
      c.addIssue({ code: "custom", path: ["branchId"], message: "required" });
    if (v.activity !== "NONE" && !v.pest)
      c.addIssue({ code: "custom", path: ["pest"], message: "pestRequired" });
    // A sighting with no device is activity by definition.
    if (!v.deviceId && v.activity === "NONE")
      c.addIssue({ code: "custom", path: ["activity"], message: "sightingNeedsActivity" });
  });

/** Days from a date to another (ISO dates). */
export function daysBetween(from: string, to: string) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** Devices past their check interval, longest overdue first; never checked counts as due. */
export function devicesDue(
  devices: ReadonlyArray<{
    id: string;
    code: string;
    checkEveryDays: number;
    lastCheckedOn: string | null;
  }>,
  today: string,
) {
  return devices
    .map((d) => ({
      ...d,
      overdueDays:
        d.lastCheckedOn === null ? null : daysBetween(d.lastCheckedOn, today) - d.checkEveryDays,
    }))
    .filter((d) => d.overdueDays === null || d.overdueDays > 0)
    .sort(
      (a, b) =>
        (b.overdueDays ?? Infinity) - (a.overdueDays ?? Infinity) || a.code.localeCompare(b.code),
    );
}

// ─── Food fraud and food defense (ADR-320) ───

export const ASSESSMENT_KINDS = ["FRAUD", "DEFENSE"] as const;
export type AssessmentKind = (typeof ASSESSMENT_KINDS)[number];

/** General threat categories to sort lines by; the threats themselves are the organization's. */
export const THREATS: Record<AssessmentKind, readonly string[]> = {
  FRAUD: [
    "SUBSTITUTION",
    "DILUTION",
    "ADULTERATION",
    "MISLABELLING",
    "ORIGIN_MISREPRESENTATION",
    "COUNTERFEIT",
    "GREY_MARKET",
    "OTHER",
  ],
  DEFENSE: [
    "MALICIOUS_CONTAMINATION",
    "TAMPERING",
    "UNAUTHORISED_ACCESS",
    "INSIDER_THREAT",
    "SABOTAGE",
    "CYBER",
    "OTHER",
  ],
};

export const assessmentSchema = z.object({
  kind: z.enum(ASSESSMENT_KINDS, { error: "invalidOption" }),
  title: requiredText(200),
  scope: requiredText(1000),
});

const score1to5 = z.coerce.number().int().min(1).max(5);
const optionalScore = z
  .union([z.literal(""), score1to5])
  .optional()
  .transform((v) => (v === "" || v === undefined ? null : v));

export const lineSchema = z
  .object({
    threat: z.string().trim().min(1, { error: "required" }),
    description: requiredText(1000),
    likelihood: score1to5,
    impact: score1to5,
    controls: optionalText(1000),
    residualLikelihood: optionalScore,
    residualImpact: optionalScore,
  })
  .superRefine((v, c) => {
    if ((v.residualLikelihood === null) !== (v.residualImpact === null))
      c.addIssue({ code: "custom", path: ["residualImpact"], message: "residualBoth" });
  });

export const RISK_BANDS = ["LOW", "MEDIUM", "HIGH", "CRITICAL"] as const;
export type RiskBand = (typeof RISK_BANDS)[number];

/**
 * Likelihood × impact on 1–5 scales, banded 1–4 low, 5–9 medium, 10–14 high,
 * 15–25 critical: this app's default matrix, shown with each assessment.
 */
export function riskOf(likelihood: number, impact: number): { score: number; band: RiskBand } {
  const score = likelihood * impact;
  const band = score >= 15 ? "CRITICAL" : score >= 10 ? "HIGH" : score >= 5 ? "MEDIUM" : "LOW";
  return { score, band };
}

/** Why an assessment cannot be approved yet; empty when it can. */
export function approvalProblems(
  lines: ReadonlyArray<{ likelihood: number; impact: number; controls: string | null }>,
) {
  const problems: string[] = [];
  if (lines.length === 0) problems.push("NO_LINES");
  // A high or critical threat must say what controls it.
  if (lines.some((l) => riskOf(l.likelihood, l.impact).score >= 10 && !l.controls))
    problems.push("HIGH_WITHOUT_CONTROLS");
  return problems;
}

export const assessmentApprovalSchema = z.object({
  note: requiredText(1000),
  reviewDueOn: z.string().trim().refine(isCalendarDate, { error: "invalidDate" }),
});
