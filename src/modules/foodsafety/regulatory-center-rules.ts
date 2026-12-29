import { z } from "zod";
import { isCalendarDate } from "@/lib/dates";
import { requiredText } from "@/modules/shared/schemas";
import { CATEGORIES, JURISDICTION, type VerificationState } from "./requirement-rules";

/**
 * Regulatory Intelligence Center rules (DECISIONS.md ADR-317). Pure: the
 * service gathers the library, these find the gaps. Nothing here says what
 * any law requires; it only checks the organization's own library.
 */

/** Gulf Cooperation Council members: a business in one of them may record GCC requirements. */
export const GCC_MEMBERS = ["SA", "AE", "KW", "QA", "BH", "OM"] as const;

export const GAPS = [
  "JURISDICTION_EMPTY",
  "NOT_VERIFIED",
  "REVIEW_DUE",
  "NO_CONTROL",
  "LABEL_CHECKS_FAILING",
  "OTHER",
] as const;
export type Gap = (typeof GAPS)[number];

/** Jurisdictions the business operates in: its companies' and branches' countries, and GCC with them. */
export function scopeOf(countries: ReadonlyArray<string | null>) {
  const set = new Set(countries.filter((c): c is string => Boolean(c)).map((c) => c.toUpperCase()));
  const list = [...set].sort();
  if (list.some((c) => (GCC_MEMBERS as readonly string[]).includes(c))) list.push("GCC");
  return list;
}

export interface LibraryRow {
  id: string;
  code: string;
  jurisdiction: string;
  category: string;
  title: string;
  state: VerificationState;
  links: number;
}

export interface GapItem {
  gap: Gap;
  jurisdiction: string;
  requirement: { id: string; code: string; title: string } | null;
  /** Labels failing the requirement's checks, for LABEL_CHECKS_FAILING. */
  count?: number;
}

/**
 * The gaps in the library, most serious first: jurisdictions in scope with
 * nothing recorded, then verified requirements whose label checks fail or
 * that no control addresses, then those due for review, then drafts.
 */
export function findGaps(
  scope: readonly string[],
  rows: readonly LibraryRow[],
  failingLabels: ReadonlyMap<string, number>,
): GapItem[] {
  const live = rows.filter((r) => r.state !== "RETIRED");
  const ref = (r: LibraryRow) => ({ id: r.id, code: r.code, title: r.title });
  const counted = (r: LibraryRow) => r.state === "VERIFIED" || r.state === "REVIEW_DUE";
  return [
    ...scope
      .filter((j) => !live.some((r) => r.jurisdiction === j))
      .map((j) => ({ gap: "JURISDICTION_EMPTY" as const, jurisdiction: j, requirement: null })),
    ...live
      .filter((r) => counted(r) && (failingLabels.get(r.id) ?? 0) > 0)
      .map((r) => ({
        gap: "LABEL_CHECKS_FAILING" as const,
        jurisdiction: r.jurisdiction,
        requirement: ref(r),
        count: failingLabels.get(r.id),
      })),
    ...live
      .filter((r) => counted(r) && r.links === 0)
      .map((r) => ({
        gap: "NO_CONTROL" as const,
        jurisdiction: r.jurisdiction,
        requirement: ref(r),
      })),
    ...live
      .filter((r) => r.state === "REVIEW_DUE")
      .map((r) => ({
        gap: "REVIEW_DUE" as const,
        jurisdiction: r.jurisdiction,
        requirement: ref(r),
      })),
    ...live
      .filter((r) => r.state === "DRAFT")
      .map((r) => ({
        gap: "NOT_VERIFIED" as const,
        jurisdiction: r.jurisdiction,
        requirement: ref(r),
      })),
  ];
}

/** Per jurisdiction: how much of its library is verified, due or draft. */
export function coverage(scope: readonly string[], rows: readonly LibraryRow[]) {
  const live = rows.filter((r) => r.state !== "RETIRED");
  const all = [...new Set([...scope, ...live.map((r) => r.jurisdiction)])].sort();
  return all.map((j) => {
    const mine = live.filter((r) => r.jurisdiction === j);
    return {
      jurisdiction: j,
      inScope: scope.includes(j),
      verified: mine.filter((r) => r.state === "VERIFIED").length,
      reviewDue: mine.filter((r) => r.state === "REVIEW_DUE").length,
      drafts: mine.filter((r) => r.state === "DRAFT").length,
    };
  });
}

export const searchSchema = z.object({
  q: z.string().trim().max(100).optional().default(""),
  jurisdiction: z
    .string()
    .trim()
    .toUpperCase()
    .optional()
    .transform((v) => (v && JURISDICTION.test(v) ? v : "")),
  category: z
    .string()
    .optional()
    .transform((v) => ((CATEGORIES as readonly string[]).includes(v ?? "") ? v! : "")),
  state: z
    .string()
    .optional()
    .transform((v) => (["VERIFIED", "REVIEW_DUE", "DRAFT"].includes(v ?? "") ? v! : "")),
});

/** Free text over what a requirement says and where it comes from. */
export function matches(
  r: {
    code: string;
    title: string;
    requirementText: string;
    authority: string;
    sourceTitle: string;
    sourceReference: string;
    limitations: string | null;
  },
  q: string,
) {
  if (!q) return true;
  const needle = q.toLowerCase();
  return [
    r.code,
    r.title,
    r.requirementText,
    r.authority,
    r.sourceTitle,
    r.sourceReference,
    r.limitations ?? "",
  ]
    .join(" ")
    .toLowerCase()
    .includes(needle);
}

export const actionSchema = z.object({
  requirementId: z
    .string()
    .trim()
    .optional()
    .transform((v) => v || null),
  jurisdiction: z
    .string()
    .trim()
    .toUpperCase()
    .refine((v) => JURISDICTION.test(v), { error: "invalidJurisdiction" }),
  gap: z.enum(GAPS, { error: "invalidOption" }),
  title: requiredText(300),
  ownerUserId: z
    .string()
    .trim()
    .optional()
    .transform((v) => v || null),
  dueOn: z.string().trim().refine(isCalendarDate, { error: "invalidDate" }),
});

export const closeSchema = z.object({
  outcome: z.enum(["DONE", "CANCELLED"], { error: "invalidOption" }),
  note: requiredText(1000),
});
