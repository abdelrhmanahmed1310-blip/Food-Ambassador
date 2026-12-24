import { z } from "zod";
import { Decimal } from "@/lib/decimal";
import { optionalText, requiredText } from "@/modules/shared/schemas";

/**
 * Audit templates and their scoring (DECISIONS.md ADR-307). The score is the
 * weight of the questions answered "yes" over the weight of those answered
 * "yes" or "no"; "not applicable" counts for neither. A "no" on a knock-out
 * (critical) question fails the audit whatever the score. Pass marks and
 * questions are the organization's own; none is shipped as a standard.
 */
export const ANSWERS = ["YES", "NO", "NA"] as const;
export type Answer = (typeof ANSWERS)[number];

export interface ScoredAnswer {
  section: string;
  weight: number;
  critical: boolean;
  answer: Answer;
}

export interface AuditScore {
  /** Percent with two decimals as a string; null when nothing could be scored (all N/A). */
  score: string | null;
  knockedOut: boolean;
  passed: boolean | null;
  sections: Array<{ section: string; score: string | null; no: number }>;
}

function pct(yes: number, counted: number): string | null {
  if (counted === 0) return null;
  return new Decimal(yes)
    .div(counted)
    .times(100)
    .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
    .toFixed(2);
}

export function scoreAudit(answers: readonly ScoredAnswer[], passMark: string): AuditScore {
  const total = { yes: 0, counted: 0 };
  const bySection = new Map<string, { yes: number; counted: number; no: number }>();
  let knockedOut = false;
  for (const a of answers) {
    const s = bySection.get(a.section) ?? { yes: 0, counted: 0, no: 0 };
    if (a.answer !== "NA") {
      s.counted += a.weight;
      total.counted += a.weight;
    }
    if (a.answer === "YES") {
      s.yes += a.weight;
      total.yes += a.weight;
    }
    if (a.answer === "NO") {
      s.no += 1;
      if (a.critical) knockedOut = true;
    }
    bySection.set(a.section, s);
  }
  const score = pct(total.yes, total.counted);
  return {
    score,
    knockedOut,
    passed: knockedOut ? false : score === null ? null : new Decimal(score).gte(passMark),
    sections: [...bySection].map(([section, s]) => ({
      section,
      score: pct(s.yes, s.counted),
      no: s.no,
    })),
  };
}

/** The finding a "no" becomes at completion: a failed knock-out is critical, any other minor. */
export const findingForNo = (critical: boolean): "CRITICAL" | "MINOR" =>
  critical ? "CRITICAL" : "MINOR";

export const templateSchema = z.object({
  code: z
    .string()
    .trim()
    .toUpperCase()
    .refine((v) => /^[A-Z0-9][A-Z0-9._-]{0,29}$/.test(v), { error: "invalidCode" }),
  name: requiredText(160),
  description: optionalText(1000),
  passMark: z
    .string()
    .trim()
    .refine((v) => /^\d{1,3}(\.\d{1,2})?$/.test(v) && Number(v) > 0 && Number(v) <= 100, {
      error: "invalidPassMark",
    }),
});

export const questionSchema = z.object({
  section: requiredText(120),
  text: requiredText(500),
  weight: z.coerce
    .number()
    .int()
    .min(1, { error: "invalidWeight" })
    .max(10, { error: "invalidWeight" }),
  critical: z
    .string()
    .optional()
    .transform((v) => v === "on" || v === "true"),
});
