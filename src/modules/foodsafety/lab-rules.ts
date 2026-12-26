import { z } from "zod";
import { NUTRIENTS } from "@/modules/nutrition/rules";
import { Decimal } from "@/lib/decimal";
import { isCalendarDate } from "@/lib/dates";
import {
  optionalText,
  optionalUuidSchema,
  requiredText,
  uuidSchema,
} from "@/modules/shared/schemas";

/**
 * Laboratory samples and results (DECISIONS.md ADR-309). A sample is planned,
 * sent and resulted; each result is the laboratory's own, as printed. Its
 * outcome is either the laboratory's verdict, or, when a number and the
 * organization's own limits are entered, the number against those limits.
 * No limit is shipped: specifications are the organization's to enter.
 */
export const SAMPLE_TYPES = [
  "PRODUCT",
  "SURFACE_SWAB",
  "HAND_SWAB",
  "WATER",
  "ICE",
  "AIR",
  "OTHER",
] as const;
export const LAB_OUTCOMES = ["PASS", "FAIL", "NOT_STATED"] as const;
export type LabOutcome = (typeof LAB_OUTCOMES)[number];

const date = z.string().trim().refine(isCalendarDate, { error: "invalidDate" });
const decimal = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v ? v : undefined))
  .refine((v) => v === undefined || /^-?\d{1,12}(\.\d{1,6})?$/.test(v), { error: "invalidNumber" });

export const sampleSchema = z.object({
  branchId: uuidSchema,
  sampleType: z.enum(SAMPLE_TYPES, { error: "invalidOption" }),
  productId: optionalUuidSchema,
  lotCode: optionalText(80),
  description: requiredText(500),
  laboratory: requiredText(160),
  plannedOn: date,
});

export const sentSchema = z.object({ sentOn: date, labReference: optionalText(80) });

export const resultSchema = z
  .object({
    parameter: requiredText(200),
    resultText: requiredText(100),
    value: decimal,
    unit: optionalText(40),
    specMin: decimal,
    specMax: decimal,
    labOutcome: z.enum(LAB_OUTCOMES, { error: "invalidOption" }).default("NOT_STATED"),
    // The nutrient this result measures, when it is one (ADR-312).
    nutrient: z
      .string()
      .optional()
      .transform((v) => (v ? v : undefined))
      .pipe(z.enum(NUTRIENTS, { error: "invalidOption" }).optional()),
  })
  .refine((r) => !r.specMin || !r.specMax || new Decimal(r.specMin).lte(r.specMax), {
    error: "invalidRange",
    path: ["specMax"],
  });
export const resultsSchema = z.object({
  results: z.array(resultSchema).min(1, { error: "required" }).max(60),
});

export type ResultInput = z.infer<typeof resultSchema>;

/**
 * The outcome of one result: the number against the limits entered when both
 * exist (calculated), otherwise the laboratory's own verdict (or not stated).
 */
export function judgeResult(r: {
  value?: string;
  specMin?: string;
  specMax?: string;
  labOutcome: ResultInput["labOutcome"];
}): {
  outcome: LabOutcome;
  source: "LAB" | "CALCULATED";
} {
  if (r.value !== undefined && (r.specMin !== undefined || r.specMax !== undefined)) {
    const v = new Decimal(r.value);
    const ok =
      (r.specMin === undefined || v.gte(r.specMin)) &&
      (r.specMax === undefined || v.lte(r.specMax));
    return { outcome: ok ? "PASS" : "FAIL", source: "CALCULATED" };
  }
  return { outcome: r.labOutcome, source: "LAB" };
}

/** Planned and its date passed without being sent. */
export const sampleOverdue = (status: string, plannedOn: string, today: string) =>
  status === "PLANNED" && plannedOn < today;
