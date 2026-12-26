import { describe, expect, it } from "vitest";
import { appliesFor, checkLabel, labelRuleSchema, type CheckedLabel } from "./label-rule-rules";

const nutrients = (over: Record<string, string | null> = {}) =>
  ({
    energyKcal: "120",
    energyKj: "502",
    fat: "4",
    saturatedFat: "1",
    carbohydrate: "15",
    sugars: "3",
    fibre: null,
    protein: "6",
    salt: "0.8",
    sodium: null,
    ...over,
  }) as CheckedLabel["per100"];
const label: CheckedLabel = {
  recipe: { nameAr: "سلطة" },
  per100: nutrients(),
  perPortion: null,
  ingredients: [
    { sku: "TOM", nameAr: "طماطم" },
    { sku: "OIL", nameAr: null },
  ],
};

describe("label checks (ADR-311)", () => {
  it("tests names and the ingredient list", () => {
    expect(checkLabel(label, { kind: "ARABIC_NAME", nutrient: null }).outcome).toBe("PASS");
    expect(
      checkLabel({ ...label, recipe: { nameAr: " " } }, { kind: "ARABIC_NAME", nutrient: null })
        .outcome,
    ).toBe("FAIL");
    expect(checkLabel(label, { kind: "ARABIC_INGREDIENTS", nutrient: null })).toEqual({
      outcome: "FAIL",
      missing: ["OIL"],
    });
    expect(
      checkLabel({ ...label, ingredients: [] }, { kind: "INGREDIENT_LIST", nutrient: null })
        .outcome,
    ).toBe("FAIL");
  });

  it("tests nutrients and the basis declared", () => {
    expect(checkLabel(label, { kind: "NUTRIENT_DECLARED", nutrient: "salt" }).outcome).toBe("PASS");
    expect(checkLabel(label, { kind: "NUTRIENT_DECLARED", nutrient: "fibre" }).outcome).toBe(
      "FAIL",
    );
    expect(checkLabel(label, { kind: "PER_100_DECLARED", nutrient: null }).outcome).toBe("PASS");
    expect(checkLabel(label, { kind: "PER_PORTION_DECLARED", nutrient: null }).outcome).toBe(
      "FAIL",
    );
  });

  it("applies only verified requirements, and checks a nutrient is named only for nutrient checks", () => {
    expect(appliesFor("VERIFIED")).toBe(true);
    expect(appliesFor("REVIEW_DUE")).toBe(true);
    expect(appliesFor("DRAFT")).toBe(false);
    expect(labelRuleSchema.safeParse({ kind: "NUTRIENT_DECLARED" }).success).toBe(false);
    expect(
      labelRuleSchema.safeParse({ kind: "NUTRIENT_DECLARED", nutrient: "fibre" }).success,
    ).toBe(true);
    expect(labelRuleSchema.safeParse({ kind: "ARABIC_NAME", nutrient: "fibre" }).success).toBe(
      false,
    );
  });
});
