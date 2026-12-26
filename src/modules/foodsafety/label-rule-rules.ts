import { z } from "zod";
import { NUTRIENTS, type Nutrient } from "@/modules/nutrition/rules";

/**
 * Label checks (DECISIONS.md ADR-311): each check tests one property a
 * generated label (ADR-040) must show, and belongs to a labelling
 * requirement the organization entered and verified (ADR-310). The checks
 * test only what the label holds; nothing is read into a requirement's text.
 */
export const LABEL_RULE_KINDS = [
  "ARABIC_NAME",
  "ARABIC_INGREDIENTS",
  "INGREDIENT_LIST",
  "NUTRIENT_DECLARED",
  "PER_100_DECLARED",
  "PER_PORTION_DECLARED",
] as const;
export type LabelRuleKind = (typeof LABEL_RULE_KINDS)[number];

export const labelRuleSchema = z
  .object({
    kind: z.enum(LABEL_RULE_KINDS, { error: "invalidOption" }),
    nutrient: z
      .string()
      .optional()
      .transform((v) => (v ? v : undefined))
      .pipe(z.enum(NUTRIENTS, { error: "invalidOption" }).optional()),
  })
  .refine((r) => (r.kind === "NUTRIENT_DECLARED") === (r.nutrient !== undefined), {
    error: "nutrientRequired",
    path: ["nutrient"],
  });

/** What a check reads from a label. */
export interface CheckedLabel {
  recipe: { nameAr: string | null };
  per100: Record<Nutrient, string | null> | null;
  perPortion: Record<Nutrient, string | null> | null;
  ingredients: Array<{ sku: string; nameAr: string | null }>;
}

export interface CheckResult {
  outcome: "PASS" | "FAIL";
  /** Ingredient SKUs with no Arabic name, for that check. */
  missing?: string[];
}

export function checkLabel(
  label: CheckedLabel,
  rule: { kind: string; nutrient: string | null },
): CheckResult {
  const pass = (ok: boolean): CheckResult => ({ outcome: ok ? "PASS" : "FAIL" });
  switch (rule.kind as LabelRuleKind) {
    case "ARABIC_NAME":
      return pass(Boolean(label.recipe.nameAr?.trim()));
    case "ARABIC_INGREDIENTS": {
      const missing = label.ingredients.filter((i) => !i.nameAr?.trim()).map((i) => i.sku);
      return missing.length ? { outcome: "FAIL", missing } : { outcome: "PASS" };
    }
    case "INGREDIENT_LIST":
      return pass(label.ingredients.length > 0);
    case "NUTRIENT_DECLARED": {
      const n = rule.nutrient as Nutrient;
      return pass((label.per100?.[n] ?? label.perPortion?.[n] ?? null) !== null);
    }
    case "PER_100_DECLARED":
      return pass(label.per100 !== null);
    case "PER_PORTION_DECLARED":
      return pass(label.perPortion !== null);
  }
}

/** A check counts only against a requirement that is verified (or verified and due for review). */
export const appliesFor = (state: string) => state === "VERIFIED" || state === "REVIEW_DUE";
