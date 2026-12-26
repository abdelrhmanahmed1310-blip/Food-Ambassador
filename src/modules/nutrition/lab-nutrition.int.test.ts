import { beforeAll, describe, expect, it } from "vitest";
import { createProduct, listUnits } from "@/modules/catalog/service";
import { markSampleSent, planSample, recordSampleResults } from "@/modules/foodsafety/lab";
import { businessDate } from "@/modules/inventory/rules";
import { setRecipeOutputProduct } from "@/modules/production/service";
import { activateVersion, addIngredient, createRecipe } from "@/modules/recipes/recipes";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant } from "../../../test/support/factories";
import {
  labComparison,
  profileFromLabSample,
  recordNutritionProfile,
  verifyNutritionProfile,
} from "./service";

/** Lab-measured nutrition (ADR-312). */

let ctx: TenantContext;
let qa: TenantContext;
let branch: string;
let sauce: string;
let recipeId: string;
let sampleId: string;

async function expectRule(promise: Promise<unknown>, rule: string) {
  try {
    await promise;
  } catch (e) {
    const err = e as { code?: string; details?: { rule?: string } };
    expect(err.details?.rule ?? err.code).toBe(rule);
    return;
  }
  throw new Error(`Expected ${rule}`);
}

beforeAll(async () => {
  ({ ctx } = await createTenant("lab-nutrition"));
  qa = (await addMember(ctx, "food_safety", {}, "lab-nutrition-qa")).ctx;
  branch = (
    await createBranch(ctx, { code: "CK", name: "Central kitchen", type: "CENTRAL_KITCHEN" })
  ).id;
  const units = Object.fromEntries((await listUnits(ctx)).map((u) => [u.code, u.id]));
  const tomato = (
    await createProduct(ctx, {
      sku: "TOM",
      nameEn: "Tomato",
      type: "RAW_MATERIAL",
      baseUomId: units.kg,
    })
  ).id;
  await recordNutritionProfile(ctx, tomato, {
    basis: "PER_100G",
    source: "SUPPLIER_SPEC",
    reference: "Grower spec",
    energyKcal: "20",
    fat: "0.2",
    saturatedFat: "0",
    carbohydrate: "4",
    sugars: "3",
    protein: "1",
    salt: "0.5",
  });
  await verifyNutritionProfile(qa, tomato);
  sauce = (
    await createProduct(ctx, {
      sku: "SAUCE",
      nameEn: "Tomato sauce",
      type: "SEMI_FINISHED",
      baseUomId: units.kg,
    })
  ).id;
  const r = await createRecipe(ctx, {
    code: "SAUCE",
    name: "Tomato sauce",
    type: "PREPARATION",
    yieldQuantity: "1",
    yieldUomId: units.kg,
  });
  await addIngredient(ctx, r!.versionId, {
    item: `product:${tomato}`,
    quantity: "1",
    uomId: units.kg,
  });
  await activateVersion(ctx, r!.versionId);
  await setRecipeOutputProduct(ctx, r!.id, { productId: sauce });
  recipeId = r!.id;
});

describe("lab-measured nutrition (ADR-312)", () => {
  it("needs a resulted sample of a product with a nutrient result", async () => {
    sampleId = (
      await planSample(ctx, {
        branchId: branch,
        sampleType: "PRODUCT",
        productId: sauce,
        description: "Batch 12 for nutrition analysis",
        laboratory: "City Lab",
        plannedOn: businessDate(ctx.timeZone),
      })
    ).id;
    await expectRule(
      profileFromLabSample(ctx, sampleId, { basis: "PER_100G" }),
      "LAB_SAMPLE_NOT_USABLE",
    );
    await markSampleSent(ctx, sampleId, {
      sentOn: businessDate(ctx.timeZone),
      labReference: "CL-1",
    });
    await recordSampleResults(ctx, sampleId, {
      results: [
        {
          parameter: "Energy",
          resultText: "22",
          value: "22",
          unit: "kcal/100g",
          nutrient: "energyKcal",
        },
        { parameter: "Fat", resultText: "0.3", value: "0.3", unit: "g/100g", nutrient: "fat" },
        {
          parameter: "Sodium",
          resultText: "180",
          value: "180",
          unit: "mg/100g",
          nutrient: "sodium",
        },
        { parameter: "Protein", resultText: "1.1", value: "1.1", unit: "%", nutrient: "protein" },
        { parameter: "Listeria spp.", resultText: "Not detected", labOutcome: "PASS" },
      ],
    });
  });

  it("compares the recipe's calculated values with what the lab measured, without judging", async () => {
    const cmp = await labComparison(ctx, recipeId);
    expect(cmp.hasOutput).toBe(true);
    expect(cmp.samples).toHaveLength(1);
    expect(cmp.samples[0].rows).toEqual([
      { nutrient: "energyKcal", calculated: "20", measured: "22", difference: "2", percent: "10" },
      { nutrient: "fat", calculated: "0.2", measured: "0.3", difference: "0.1", percent: "50" },
      { nutrient: "sodium", calculated: null, measured: "0.18", difference: null, percent: null },
    ]);
    expect(cmp.samples[0].problems).toEqual([{ parameter: "Protein", reason: "UNIT" }]);
  });

  it("records the lab values as the product's profile, linked to the sample, still to be verified by another person", async () => {
    const p = await profileFromLabSample(ctx, sampleId, { basis: "PER_100G" });
    const row = await getDb().nutritionProfile.findUniqueOrThrow({ where: { id: p.id } });
    expect(row).toMatchObject({
      source: "LAB",
      labSampleId: sampleId,
      verifiedAt: null,
      productId: sauce,
    });
    expect(row.reference).toMatch(/^LAB-\d{4}-\d{6} · City Lab · CL-1$/);
    expect(row.note).toBe("Not used: Protein (UNIT)");
    expect([
      row.energyKcal?.toFixed(),
      row.fat?.toFixed(),
      row.sodium?.toFixed(),
      row.protein,
    ]).toEqual(["22", "0.3", "0.18", null]);
    await expectRule(verifyNutritionProfile(ctx, sauce), "NUTRITION_SELF_VERIFY");
    await verifyNutritionProfile(qa, sauce);
  });
});
