import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { toCsv } from "@/lib/csv";
import { createProduct, listUnits } from "@/modules/catalog/service";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { importRecipes, RECIPE_TEMPLATE } from "./recipe-import";
import { createRecipe } from "./recipes";

/** Recipes by upload (ADR-275). */

let ctx: TenantContext;
let units: Record<string, string>;

const HEAD = [
  "recipe_code",
  "recipe_name",
  "recipe_name_ar",
  "type",
  "yield_quantity",
  "yield_unit",
  "portions",
  "status",
  "ingredient",
  "ingredient_type",
  "quantity",
  "unit",
  "waste_percent",
  "note",
];
const file = (...rows: string[][]) => toCsv(HEAD, rows);
const recipe = (code: string) =>
  getDb().recipe.findFirst({
    where: { organizationId: ctx.organizationId, code },
    include: {
      versions: { include: { ingredients: { orderBy: { lineNo: "asc" } }, snapshots: true } },
    },
  });

beforeAll(async () => {
  ({ ctx } = await createTenant("recipe-import"));
  units = Object.fromEntries((await listUnits(ctx)).map((u) => [u.code, u.id]));
  for (const [sku, unit] of [
    ["TOMATO", "kg"],
    ["OIL", "l"],
    ["PASTA", "kg"],
    ["EGG", "each"],
  ])
    await createProduct(ctx, { sku, nameEn: sku, type: "RAW_MATERIAL", baseUomId: units[unit] });
  // An existing preparation, and a product whose SKU is also a recipe code.
  await createProduct(ctx, {
    sku: "STOCK",
    nameEn: "Stock cube",
    type: "RAW_MATERIAL",
    baseUomId: units.each,
  });
  await createRecipe(ctx, {
    code: "STOCK",
    name: "Chicken stock",
    type: "PREPARATION",
    yieldQuantity: "10",
    yieldUomId: units.l,
  });
  await createRecipe(ctx, {
    code: "OLD",
    name: "Old dish",
    type: "DISH",
    yieldQuantity: "1",
    yieldUomId: units.each,
    portions: "1",
  });
});

afterAll(async () => {
  await getDb().$disconnect();
});

describe("recipe upload (ADR-275)", () => {
  it("imports its own template's shape: a preparation used by a dish in the same file", async () => {
    const r = await importRecipes(ctx, RECIPE_TEMPLATE);
    expect(r).toMatchObject({ ok: true, recipes: 2, lines: 4, activated: 2 });
    const sauce = (await recipe("TOMSAUCE"))!;
    expect(sauce).toMatchObject({
      type: "PREPARATION",
      name: "Tomato sauce",
      nameAr: "صلصة الطماطم",
    });
    const v = sauce.versions[0];
    expect(v.status).toBe("ACTIVE");
    expect(v.yieldQuantity.toFixed()).toBe("5");
    expect(
      v.ingredients.map((i) => [i.lineNo, i.quantity.toFixed(), i.wasteFraction.toFixed(), i.note]),
    ).toEqual([
      [1, "6", "0.1", "Peeled"],
      [2, "0.2", "0", null],
    ]);
    expect(v.snapshots).toHaveLength(1);
    const pasta = (await recipe("PASTA1"))!;
    expect(pasta.versions[0].portions?.toFixed()).toBe("1");
    expect(pasta.versions[0].ingredients[1].subRecipeId).toBe(sauce.id);
  });

  it("keeps a recipe marked DRAFT as a draft, and uses existing preparations", async () => {
    const r = await importRecipes(
      ctx,
      file(
        [
          "SOUP",
          "Soup",
          "",
          "dish",
          "4",
          "each",
          "4",
          "draft",
          "STOCK",
          "RECIPE",
          "1",
          "l",
          "",
          "",
        ],
        ["SOUP", "", "", "", "", "", "", "", "EGG", "", "2", "each", "", ""],
      ),
    );
    expect(r).toMatchObject({ ok: true, recipes: 1, activated: 0 });
    const soup = (await recipe("SOUP"))!;
    expect(soup.versions[0].status).toBe("DRAFT");
    expect(soup.versions[0].ingredients[0].subRecipeId).not.toBeNull();
  });

  it("saves nothing when any row is wrong, and says which", async () => {
    const count = await getDb().recipe.count({ where: { organizationId: ctx.organizationId } });
    const r = await importRecipes(
      ctx,
      file(
        ["OLD", "Again", "", "DISH", "1", "each", "1", "", "EGG", "", "1", "each", "", ""],
        ["NOPORT", "No portions", "", "DISH", "1", "each", "", "", "EGG", "", "1", "each", "", ""],
        ["MIX", "Mix", "", "DISH", "1", "each", "1", "", "STOCK", "", "1", "l", "", ""],
        ["MIX", "Other name", "", "", "", "", "", "", "GHOST", "", "1", "kg", "", ""],
        ["MIX", "", "", "", "", "", "", "", "TOMATO", "", "1", "l", "", ""],
        ["MIX", "", "", "", "", "", "", "", "EGG", "", "1", "each", "120", ""],
        ["MIX", "", "", "", "", "", "", "", "OIL", "", "1", "zz", "", ""],
        ["CAKE", "Cake", "", "PASTRY", "1", "each", "1", "", "EGG", "", "1", "each", "", ""],
      ),
    );
    expect(r.ok).toBe(false);
    expect(r.errors.map((e) => [e.row, e.column, e.message])).toEqual([
      [1, "recipe_code", "recipeCodeTaken"],
      [2, "portions", "required"],
      [3, "ingredient", "ingredientAmbiguous"],
      [4, "recipe_name", "recipeFieldsDiffer"],
      [4, "ingredient", "unknownIngredient"],
      [5, "unit", "INCOMPATIBLE_UNITS"],
      [6, "waste_percent", "aboveMaximum"],
      [7, "unit", "csvUnknownUnit"],
      [8, "type", "csvInvalidChoice"],
    ]);
    expect(await getDb().recipe.count({ where: { organizationId: ctx.organizationId } })).toBe(
      count,
    );
  });

  it("finds preparations that use each other in a circle", async () => {
    const r = await importRecipes(
      ctx,
      file(
        ["PA", "A", "", "PREPARATION", "1", "kg", "", "", "PB", "", "1", "kg", "", ""],
        ["PB", "B", "", "PREPARATION", "1", "kg", "", "", "PA", "", "1", "kg", "", ""],
      ),
    );
    expect(r.errors.map((e) => e.message)).toContain("RECIPE_CYCLE");
  });

  it("does not let an active dish rest on a draft preparation in the file", async () => {
    const r = await importRecipes(
      ctx,
      file(
        [
          "BASE",
          "Base",
          "",
          "PREPARATION",
          "1",
          "kg",
          "",
          "DRAFT",
          "TOMATO",
          "",
          "1",
          "kg",
          "",
          "",
        ],
        ["TOP", "Top", "", "DISH", "1", "each", "1", "", "BASE", "", "100", "g", "", ""],
      ),
    );
    expect(r.errors.map((e) => [e.row, e.message])).toEqual([[2, "subRecipeIsDraft"]]);
  });

  it("is for people who manage recipes", async () => {
    const cashier = (await addMember(ctx, "cashier")).ctx;
    await expectAppError(importRecipes(cashier, RECIPE_TEMPLATE), "FORBIDDEN");
  });
});
