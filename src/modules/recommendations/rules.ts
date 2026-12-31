import { z } from "zod";
import { isCalendarDate } from "@/lib/dates";
import { Decimal, DECIMAL_PATTERN } from "@/lib/decimal";
import { ROLE_KEYS } from "@/modules/agents/roles";
import { AGENT_KINDS } from "@/modules/agents/rules";
import { optionalText, requiredText } from "@/modules/shared/schemas";

/**
 * Recommendations (DECISIONS.md ADR-323): the brief's standard form for an
 * actionable recommendation. Pure rules.
 */

export const RISKS = ["LOW", "MEDIUM", "HIGH", "CRITICAL"] as const;
export const SOURCES = [
  "MANUAL",
  "HEALTH_INDEX",
  "REGULATORY",
  "AGENT",
  "VALUE",
  "HUB",
  "OTHER",
] as const;
export type Source = (typeof SOURCES)[number];

/** A page below /o/<slug>: letters, digits and a few separators, never another site. */
export const PATH = /^[a-z0-9][a-z0-9/_.=&?-]{0,200}$/;

const date = z.string().trim().refine(isCalendarDate, { error: "invalidDate" });
const checkbox = z
  .union([z.literal("on"), z.literal("true"), z.literal(""), z.boolean()])
  .optional()
  .transform((v) => v === "on" || v === "true" || v === true);

export const recommendationSchema = z
  .object({
    issue: requiredText(300),
    evidence: requiredText(2000),
    evidenceLabel: optionalText(120),
    evidencePath: z
      .string()
      .trim()
      .optional()
      .transform((v) => (v ? v.replace(/^\/+/, "") : null))
      .refine((v) => v === null || (PATH.test(v) && !v.includes("//")), { error: "invalidPath" }),
    businessImpact: requiredText(1000),
    risk: z.enum(RISKS, { error: "invalidOption" }),
    rootCause: optionalText(1000),
    rootCauseHypothesis: checkbox,
    action: requiredText(2000),
    ownerUserId: z
      .string()
      .trim()
      .optional()
      .transform((v) => v || null),
    ownerAgent: z
      .union([z.literal(""), z.enum(AGENT_KINDS)])
      .optional()
      .transform((v) => v || null),
    ownerRole: z
      .union([z.literal(""), z.enum(ROLE_KEYS)])
      .optional()
      .transform((v) => v || null),
    dueOn: date,
    resources: optionalText(1000),
    estimatedBenefit: z
      .string()
      .trim()
      .optional()
      .transform((v) => (v ? v : null))
      .refine((v) => v === null || (DECIMAL_PATTERN.test(v) && new Decimal(v).gte(0)), {
        error: "invalidNumber",
      }),
    currency: z
      .string()
      .trim()
      .toUpperCase()
      .optional()
      .transform((v) => (v ? v : null))
      .refine((v) => v === null || /^[A-Z]{3}$/.test(v), { error: "invalidCurrency" }),
    successKpi: requiredText(500),
    source: z.enum(SOURCES).optional().default("MANUAL"),
    sourceRef: optionalText(200),
  })
  .superRefine((v, c) => {
    if (!v.ownerUserId && !v.ownerAgent && !v.ownerRole)
      c.addIssue({ code: "custom", path: ["ownerUserId"], message: "ownerRequired" });
    if (v.estimatedBenefit !== null && !v.currency)
      c.addIssue({ code: "custom", path: ["currency"], message: "required" });
  });

export const decisionSchema = z.object({
  decision: z.enum(["APPROVED", "REJECTED"], { error: "invalidOption" }),
  note: requiredText(1000),
});

export const taskSchema = z.object({
  title: requiredText(300),
  ownerUserId: z.string().trim().min(1, { error: "required" }),
  dueOn: date,
});

export const effectivenessSchema = z.object({
  effective: z.enum(["EFFECTIVE", "NOT_EFFECTIVE"], { error: "invalidOption" }),
  note: requiredText(1000),
  kpiResult: optionalText(500),
});

export const cancelSchema = z.object({ note: requiredText(1000) });

/** Where a recommendation stands, in one word, for lists. */
export function stage(r: {
  approvalStatus: string;
  implementationStatus: string;
  effectiveness: string;
}) {
  if (r.approvalStatus === "PENDING") return "AWAITING_APPROVAL" as const;
  if (r.approvalStatus === "REJECTED") return "REJECTED" as const;
  if (r.implementationStatus === "CANCELLED") return "CANCELLED" as const;
  if (r.implementationStatus !== "DONE") return "IN_PROGRESS" as const;
  if (r.effectiveness === "PENDING") return "AWAITING_VERIFICATION" as const;
  return r.effectiveness as "EFFECTIVE" | "NOT_EFFECTIVE";
}
