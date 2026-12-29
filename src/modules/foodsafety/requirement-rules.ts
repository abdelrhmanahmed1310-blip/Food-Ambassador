import { z } from "zod";
import { isCalendarDate } from "@/lib/dates";
import { optionalText, requiredText, uuidSchema } from "@/modules/shared/schemas";

/**
 * Regulatory requirements library (DECISIONS.md ADR-310). The library holds
 * only what people enter from a source they have read, each with its
 * jurisdiction, authority and source reference. A requirement is VERIFIED
 * only when someone other than its author confirms it against the source,
 * with a date to check it again; past that date it shows as verification due.
 * Nothing here is shipped, generated or presented as verified otherwise.
 */
export const CATEGORIES = [
  "LICENSING",
  "HYGIENE",
  "TEMPERATURE",
  "ALLERGENS",
  "LABELLING",
  "TRACEABILITY",
  "PERSONNEL",
  "PREMISES",
  "WATER",
  "PEST_CONTROL",
  "WASTE",
  "OTHER",
] as const;
export const LINK_TYPES = [
  "FS_DOCUMENT",
  "HACCP_PLAN",
  "CHECKLIST_TEMPLATE",
  "AUDIT_TEMPLATE",
] as const;
export type LinkType = (typeof LINK_TYPES)[number];

/** An ISO country code, or a region or standard body that is not a country. */
export const JURISDICTION = /^([A-Z]{2}|GCC|CODEX|INTERNATIONAL)$/;

const date = z.string().trim().refine(isCalendarDate, { error: "invalidDate" });
const optionalDate = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v ? v : undefined))
  .refine((v) => v === undefined || isCalendarDate(v), { error: "invalidDate" });

export const requirementSchema = z.object({
  code: z
    .string()
    .trim()
    .toUpperCase()
    .refine((v) => /^[A-Z0-9][A-Z0-9._-]{0,39}$/.test(v), { error: "invalidCode" }),
  jurisdiction: z
    .string()
    .trim()
    .toUpperCase()
    .refine((v) => JURISDICTION.test(v), { error: "invalidJurisdiction" }),
  authority: requiredText(160),
  category: z.enum(CATEGORIES, { error: "invalidOption" }),
  title: requiredText(200),
  requirementText: requiredText(4000),
  sourceTitle: requiredText(300),
  sourceReference: requiredText(200),
  sourceUrl: optionalText(500).refine((v) => v === undefined || /^https:\/\/\S+$/.test(v), {
    error: "invalidUrl",
  }),
  sourceIssuedOn: optionalDate,
  // ADR-317: when it applies from, and what it does not cover.
  effectiveOn: optionalDate,
  limitations: optionalText(2000),
});
export type RequirementInput = z.infer<typeof requirementSchema>;

export const verifySchema = z.object({ note: requiredText(1000), reviewDueOn: date });
export const retireSchema = z.object({ reason: requiredText(500) });
export const linkSchema = z.object({
  entityType: z.enum(LINK_TYPES, { error: "invalidOption" }),
  entityId: uuidSchema,
});

export type VerificationState = "DRAFT" | "VERIFIED" | "REVIEW_DUE" | "RETIRED";

/** How a requirement stands today (YYYY-MM-DD). */
export function verificationState(
  status: string,
  reviewDueOn: string | null,
  today: string,
): VerificationState {
  if (status === "RETIRED") return "RETIRED";
  if (status !== "VERIFIED") return "DRAFT";
  return reviewDueOn !== null && reviewDueOn < today ? "REVIEW_DUE" : "VERIFIED";
}

/** Fields whose change means the requirement must be verified again. */
export const VERIFIED_FIELDS = [
  "jurisdiction",
  "authority",
  "category",
  "title",
  "requirementText",
  "sourceTitle",
  "sourceReference",
  "sourceUrl",
  "sourceIssuedOn",
  "effectiveOn",
  "limitations",
] as const;
