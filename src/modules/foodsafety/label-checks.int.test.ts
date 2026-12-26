import { beforeAll, describe, expect, it } from "vitest";
import { createProduct, listUnits } from "@/modules/catalog/service";
import { addDays, businessDate } from "@/modules/inventory/rules";
import { ALLERGEN_CODES } from "@/modules/nutrition/allergens";
import {
  declareAllergens,
  generateLabel,
  getLabel,
  recordNutritionProfile,
  reviewLabel,
  verifyAllergenDeclarations,
  verifyNutritionProfile,
} from "@/modules/nutrition/service";
import { activateVersion, addIngredient, createRecipe } from "@/modules/recipes/recipes";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant } from "../../../test/support/factories";
import { addLabelRule, removeLabelRule } from "./label-checks";
import { createRequirement, verifyRequirement } from "./requirements";

/** Label checks against labelling requirements (ADR-311). */

let ctx: TenantContext;
let qa: TenantContext;
let reqId: string;
let labelId: string;

async function expectRule(promise: Promise<unknown>, rule: string) {
  try {
    await promise;
  } catch (e) {
    const err = e as { code?: string; details?: { rule?: string; reason?: string } };
    expect(err.details?.rule ?? err.details?.reason ?? err.code).toBe(rule);
    return;
  }
  throw new Error(`Expected ${rule}`);
}

beforeAll(async () => {
  ({ ctx } = await createTenant("label-checks"));
  qa = (await addMember(ctx, "food_safety", {}, "label-checks-qa")).ctx;
  const units = Object.fromEntries((await listUnits(ctx)).map((u) => [u.code, u.id]));
  // An ingredient with no Arabic name, and no fibre declared.
  const flour = (
    await createProduct(ctx, {
      sku: "FLOUR",
      nameEn: "Flour",
      type: "RAW_MATERIAL",
      baseUomId: units.kg,
    })
  ).id;
  await recordNutritionProfile(ctx, flour, {
    basis: "PER_100G",
    source: "SUPPLIER_SPEC",
    reference: "Mill spec 1",
    energyKcal: "300",
    fat: "1",
    saturatedFat: "0.5",
    carbohydrate: "70",
    sugars: "1",
    protein: "10",
    salt: "0.1",
  });
  await declareAllergens(ctx, flour, {
    source: "SUPPLIER_SPEC",
    reference: "Mill spec 1",
    statements: Object.fromEntries(
      ALLERGEN_CODES.map((c) => [c, c === "GLUTEN" ? "CONTAINS" : "FREE_FROM"]),
    ),
  });
  await verifyNutritionProfile(qa, flour);
  await verifyAllergenDeclarations(qa, flour);
  const dish = await createRecipe(ctx, {
    code: "FLATBREAD",
    name: "Flatbread",
    type: "DISH",
    yieldQuantity: "1",
    yieldUomId: units.kg,
    portions: "4",
  });
  await addIngredient(ctx, dish!.versionId, {
    item: `product:${flour}`,
    quantity: "1",
    uomId: units.kg,
  });
  await activateVersion(ctx, dish!.versionId);
  labelId = (await generateLabel(ctx, dish!.id)).id;
  reqId = (
    await createRequirement(ctx, {
      code: "XX-LAB-01",
      jurisdiction: "SA",
      authority: "Example Food Authority",
      category: "LABELLING",
      title: "Arabic ingredients and salt",
      requirementText: "Ingredients in Arabic; salt declared.",
      sourceTitle: "Example labelling regulation",
      sourceReference: "Art. 4",
    })
  ).id;
});

describe("label checks (ADR-311)", () => {
  it("belong to labelling or allergen requirements, once each", async () => {
    await addLabelRule(ctx, reqId, { kind: "ARABIC_INGREDIENTS" });
    await addLabelRule(ctx, reqId, { kind: "NUTRIENT_DECLARED", nutrient: "salt" });
    await addLabelRule(ctx, reqId, { kind: "NUTRIENT_DECLARED", nutrient: "fibre" });
    await expectRule(addLabelRule(ctx, reqId, { kind: "ARABIC_INGREDIENTS" }), "checkExists");
    const hygiene = await createRequirement(ctx, {
      code: "XX-HYG-01",
      jurisdiction: "SA",
      authority: "Example Food Authority",
      category: "HYGIENE",
      title: "Hand washing",
      requirementText: "Wash hands.",
      sourceTitle: "Example hygiene regulation",
      sourceReference: "Art. 2",
    });
    await expectRule(
      addLabelRule(ctx, hygiene.id, { kind: "ARABIC_NAME" }),
      "NOT_A_LABELLING_REQUIREMENT",
    );
  });

  it("do not count while the requirement is not verified", async () => {
    const label = await getLabel(ctx, labelId);
    expect(label.checks.map((c) => c.outcome)).toEqual([
      "NOT_APPLIED",
      "NOT_APPLIED",
      "NOT_APPLIED",
    ]);
  });

  it("show what fails once verified, and a failing label is approved only with a reason", async () => {
    await verifyRequirement(qa, reqId, {
      note: "Read it",
      reviewDueOn: addDays(businessDate(ctx.timeZone), 365),
    });
    const label = await getLabel(qa, labelId);
    expect(label.checks.map((c) => [c.kind, c.nutrient, c.outcome, c.missing])).toEqual([
      ["ARABIC_INGREDIENTS", null, "FAIL", ["FLOUR"]],
      ["NUTRIENT_DECLARED", "salt", "PASS", undefined],
      ["NUTRIENT_DECLARED", "fibre", "FAIL", undefined],
    ]);
    await expectRule(reviewLabel(qa, labelId, { decision: "APPROVE" }), "LABEL_CHECKS_FAILED");
    // Removing a check takes it out of the result.
    await removeLabelRule(ctx, label.checks[2].ruleId);
    await reviewLabel(qa, labelId, {
      decision: "APPROVE",
      note: "Arabic names are printed on the sticker",
    });
    const entry = await getDb().auditEvent.findFirst({
      where: {
        organizationId: ctx.organizationId,
        entityId: labelId,
        action: { endsWith: "approved" },
      },
    });
    expect(entry?.changes).toMatchObject({ failedChecks: ["XX-LAB-01:ARABIC_INGREDIENTS"] });
  });
});
