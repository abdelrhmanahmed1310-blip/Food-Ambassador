import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createProduct, listUnits } from "@/modules/catalog/service";
import { postOpeningBalance } from "@/modules/inventory/operations";
import { businessDate } from "@/modules/inventory/rules";
import { createFood } from "@/modules/nutrition/engine/foods";
import { chooseProductReference } from "@/modules/nutrition/product-reference";
import { declareAllergens } from "@/modules/nutrition/service";
import { addRecipePrice, updateRecipeSettings } from "@/modules/recipes/menu";
import {
  activateVersion,
  addIngredient,
  createDraftVersion,
  createRecipe,
} from "@/modules/recipes/recipes";
import { createBranch } from "@/modules/sites/branches";
import { createWarehouse } from "@/modules/sites/warehouses";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { decideProposal, getRun, listProposals, runAgentNow, updateAgent } from "./service";

/** The menu & margin agent proposes same-food ingredient swaps (ADR-165). */

let ctx: TenantContext;
let finance: TenantContext;
let units: Record<string, string>;
let warehouseId: string;
let salad: string;
const ids: Record<string, string> = {};

const today = () => businessDate(ctx.timeZone);
const switchOn = (settings: Record<string, unknown> = {}) =>
  updateAgent(ctx, "MENU_MARGIN", { enabled: true, autonomy: "SUGGEST", runHour: "6", settings });
async function runNow() {
  const r = await runAgentNow(ctx, "MENU_MARGIN");
  expect(r.error).toBeUndefined();
  return getRun(ctx, r.runId);
}
const open = async (who: TenantContext) =>
  (await listProposals(who)).items.filter((p) => p.kind === "RECIPE_CHANGE");

async function product(sku: string, unitCost: string, foodId: string) {
  const id = (
    await createProduct(ctx, { sku, nameEn: sku, type: "RAW_MATERIAL", baseUomId: units.kg })
  ).id;
  await postOpeningBalance(ctx, {
    warehouseId,
    productId: id,
    quantity: "10",
    uomId: units.kg,
    unitCost,
  });
  await chooseProductReference(ctx, id, { foodId });
  ids[sku] = id;
  return id;
}

async function dish(code: string, ingredient: string, price: string) {
  const r = await createRecipe(ctx, {
    code,
    name: code,
    type: "DISH",
    yieldQuantity: "1",
    yieldUomId: units.each,
    portions: "1",
  });
  await addIngredient(ctx, r!.versionId, {
    item: `product:${ingredient}`,
    quantity: "0.5",
    uomId: units.kg,
  });
  await activateVersion(ctx, r!.versionId);
  await addRecipePrice(ctx, r!.id, { price, effectiveFrom: today() });
  return r!.id;
}

beforeAll(async () => {
  ({ ctx } = await createTenant("recipe-change"));
  finance = (await addMember(ctx, "finance", {}, "recipe-change-finance")).ctx;
  units = Object.fromEntries((await listUnits(ctx)).map((u) => [u.code, u.id]));
  const branchId = (await createBranch(ctx, { code: "RUH", name: "Riyadh", type: "RESTAURANT" }))
    .id;
  warehouseId = (await createWarehouse(ctx, { branchId, code: "MAIN", name: "Main", type: "MAIN" }))
    .id;
  const food = (
    await createFood(ctx, {
      name: "Tomatoes, red, raw (test)",
      basis: "PER_100G",
      values: { energy_kcal: "18" },
    })
  ).id;
  // The same food from three sources: 20, 12 and 8 a kg.
  const tomato = await product("TOMA", "20", food);
  const tomb = await product("TOMB", "12", food);
  const tomc = await product("TOMC", "8", food);
  // The cheapest may contain celery: never proposed in place of TOMA.
  await declareAllergens(ctx, tomc, {
    source: "SUPPLIER_SPEC",
    reference: "Spec 7",
    statements: { CELERY: "MAY_CONTAIN" },
  });
  // Salad: 0.5 kg of TOMA (10 a portion) at 25, against a 30 % target.
  salad = await dish("SALAD", tomato, "25");
  // Soup is above target too, but a draft is open on it.
  const soup = await dish("SOUP", tomato, "20");
  await createDraftVersion(ctx, soup);
  // Sauce uses TOMB: the only cheaper one is TOMC, whose allergens differ.
  await dish("SAUCE", tomb, "15");
  await updateRecipeSettings(ctx, { targetPercent: "30" });
});

afterAll(async () => {
  await getDb().$disconnect();
});

describe("Recipe-change proposals (ADR-165)", () => {
  it("proposes the cheapest same-food swap with the same allergens, beside the price", async () => {
    await switchOn();
    const run = await runNow();
    expect(run.summary).toMatchObject({ aboveTarget: 3, recipeChanges: 1, draftsOpen: 1 });
    expect(run.findings.find((f) => f.code === "SUBSTITUTE_ALLERGENS_DIFFER")?.params).toEqual({
      count: 1,
    });
    const [p] = await open(ctx);
    expect(p.entityId).toBe(salad);
    expect(p.title).toBe("SALAD · TOMA → TOMB");
    expect(p.detail).toMatchObject({
      dish: "SALAD",
      from: { sku: "TOMA" },
      to: { sku: "TOMB" },
      lines: 1,
      costPerPortion: "10.00",
      newCostPerPortion: "6.00",
      foodCostPercent: "40.0",
      newFoodCostPercent: "24.0",
      targetPercent: "30.0",
    });
    // The price proposals are still made.
    expect((await listProposals(ctx)).items.filter((x) => x.kind === "PRICE_CHANGE")).toHaveLength(
      3,
    );
    // Only people who manage recipes see and decide it.
    expect(await open(finance)).toEqual([]);
    await expectAppError(decideProposal(finance, p.id, { decision: "APPROVE" }), "FORBIDDEN");
  });

  it("makes a draft with the swap on approval and leaves the active recipe as it is", async () => {
    const [p] = await open(ctx);
    await decideProposal(ctx, p.id, { decision: "APPROVE" });
    const versions = await getDb().recipeVersion.findMany({
      where: { organizationId: ctx.organizationId, recipeId: salad },
      include: { ingredients: true },
      orderBy: { versionNo: "asc" },
    });
    expect(versions.map((v) => [v.status, v.ingredients[0].productId])).toEqual([
      ["ACTIVE", ids.TOMA],
      ["DRAFT", ids.TOMB],
    ]);
    const decided = await getDb().agentProposal.findUniqueOrThrow({ where: { id: p.id } });
    expect([decided.status, (decided.detail as { draftVersionId: string }).draftVersionId]).toEqual(
      ["APPROVED", versions[1].id],
    );
    // Not proposed again while it waits to be activated.
    const again = await runNow();
    expect(again.summary).toMatchObject({ recipeChanges: 0, draftsOpen: 2 });
    expect(await open(ctx)).toEqual([]);
  });

  it("refuses a swap the recipe no longer allows, and can be switched off", async () => {
    // Discard the draft, then a new proposal on a dish that has a draft again.
    await getDb().recipeVersion.deleteMany({
      where: { organizationId: ctx.organizationId, recipeId: salad, status: "DRAFT" },
    });
    await getDb().agentProposal.updateMany({
      where: { organizationId: ctx.organizationId, kind: "RECIPE_CHANGE" },
      data: { decidedAt: new Date(Date.now() - 31 * 86_400_000) },
    });
    await runNow();
    const [p] = await open(ctx);
    await createDraftVersion(ctx, salad);
    await expectAppError(
      decideProposal(ctx, p.id, { decision: "APPROVE" }),
      "BUSINESS_RULE_VIOLATION",
    );
    expect((await getDb().agentProposal.findUniqueOrThrow({ where: { id: p.id } })).status).toBe(
      "OPEN",
    );

    await switchOn({ proposeRecipeChanges: false });
    const off = await runNow();
    expect(off.summary).toMatchObject({ recipeChanges: 0, draftsOpen: 0 });
  });
});
