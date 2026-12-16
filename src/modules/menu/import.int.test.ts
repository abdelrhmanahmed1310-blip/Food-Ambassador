import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { toCsv } from "@/lib/csv";
import { createProduct, listUnits } from "@/modules/catalog/service";
import { importRecipes, RECIPE_TEMPLATE } from "@/modules/recipes/recipe-import";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { importMenu, MENU_TEMPLATE } from "./import";
import { createMenuCategory } from "./service";

/** Menu items and prices by upload (ADR-277). */

let ctx: TenantContext;
let jed: string;

const HEAD = [
  "item_code",
  "name",
  "name_ar",
  "category",
  "recipe_code",
  "sku",
  "product_quantity",
  "barcode",
  "tax_code",
  "branch_code",
  "price_dine_in",
  "price_takeaway",
  "price_delivery",
  "effective_from",
];
const file = (...rows: string[][]) => toCsv(HEAD, rows);
const item = (code: string) =>
  getDb().menuItem.findFirst({
    where: { organizationId: ctx.organizationId, code },
    include: {
      category: true,
      prices: { orderBy: [{ branchId: "asc" }, { channel: "asc" }, { effectiveFrom: "asc" }] },
    },
  });

beforeAll(async () => {
  ({ ctx } = await createTenant("menu-import"));
  const units = Object.fromEntries((await listUnits(ctx)).map((u) => [u.code, u.id]));
  for (const [sku, unit] of [
    ["TOMATO", "kg"],
    ["OIL", "l"],
    ["PASTA", "kg"],
    ["WATER-330", "each"],
  ])
    await createProduct(ctx, { sku, nameEn: sku, type: "RAW_MATERIAL", baseUomId: units[unit] });
  // The recipe template's dish PASTA1, used by the menu template.
  expect((await importRecipes(ctx, RECIPE_TEMPLATE)).ok).toBe(true);
  await createBranch(ctx, { code: "RYD", name: "Riyadh", type: "RESTAURANT" });
  jed = (await createBranch(ctx, { code: "JED", name: "Jeddah", type: "RESTAURANT" })).id;
  await createMenuCategory(ctx, { name: "Mains" });
});

afterAll(async () => {
  await getDb().$disconnect();
});

describe("menu upload (ADR-277)", () => {
  it("imports its own template: a dish and a product, a new category, branch prices", async () => {
    const r = await importMenu(ctx, MENU_TEMPLATE);
    expect(r).toMatchObject({ ok: true, items: 2, prices: 9, categories: 1 });
    const pasta = (await item("PASTA1"))!;
    expect(pasta.category.name).toBe("Mains");
    expect(pasta.recipeId).not.toBeNull();
    expect(
      pasta.prices
        .map((p) => `${p.branchId === jed ? "JED" : "ALL"} ${p.channel} ${p.price.toFixed()}`)
        .sort(),
    ).toEqual([
      "ALL DELIVERY 49",
      "ALL DINE_IN 45",
      "ALL TAKEAWAY 45",
      "JED DELIVERY 52",
      "JED DINE_IN 48",
      "JED TAKEAWAY 48",
    ]);
    const water = (await item("WATER"))!;
    expect(water.category.name).toBe("Drinks");
    expect(water.barcode).toBe("6281234567895");
    expect(water.productQuantity?.toFixed()).toBe("1");
  });

  it("adds dated prices to an existing item, and leaves the item as it is", async () => {
    const r = await importMenu(
      ctx,
      file(["PASTA1", "", "", "", "", "", "", "", "", "", "50", "", "", "2027-02-01"]),
    );
    expect(r).toMatchObject({ ok: true, items: 0, prices: 1 });
    const pasta = (await item("PASTA1"))!;
    expect(pasta.prices.filter((p) => p.channel === "DINE_IN" && !p.branchId)).toHaveLength(2);
  });

  it("saves nothing when any row is wrong, and says which", async () => {
    const categories = await getDb().menuCategory.count({
      where: { organizationId: ctx.organizationId },
    });
    const r = await importMenu(
      ctx,
      file(
        ["SALAD", "Salad", "", "Starters", "", "OIL", "", "", "", "", "20", "", "", ""],
        ["PASTA1", "Renamed", "", "", "", "", "", "", "", "", "51", "", "", ""],
        ["SOUP", "Soup", "", "Starters", "NOREC", "", "", "", "", "", "9", "", "", ""],
        ["BREAD", "Bread", "", "Starters", "", "NOSKU", "", "", "", "", "2", "", "", ""],
        ["CAKE", "Cake", "", "", "PASTA1", "", "", "", "", "", "5", "", "", ""],
        ["SALAD", "", "", "", "", "", "", "", "", "XXX", "21", "", "", ""],
        ["PASTA1", "", "", "", "", "", "", "", "", "", "", "", "", "2027-02-01"],
        ["PASTA1", "", "", "", "", "", "", "", "", "", "50", "", "", "2027-02-01"],
        [
          "JUICE",
          "Juice",
          "",
          "Drinks",
          "",
          "WATER-330",
          "",
          "6281234567895",
          "",
          "",
          "4",
          "",
          "",
          "",
        ],
        ["TEA", "Tea", "", "Drinks", "", "OIL", "", "", "", "", "abc", "", "", ""],
      ),
    );
    expect(r.ok).toBe(false);
    expect(r.errors.map((e) => [e.row, e.column, e.message])).toEqual([
      [2, "name", "menuItemExists"],
      [3, "recipe_code", "unknownRecipe"],
      [4, "sku", "unknownSku"],
      [5, "category", "required"],
      [6, "branch_code", "unknownBranch"],
      [7, "price_dine_in", "menuPriceRequired"],
      [8, "price_dine_in", "menuPriceDateTaken"],
      [9, "barcode", "menuBarcodeTaken"],
      [10, "price_dine_in", "invalidDecimal"],
    ]);
    // The category Starters, made on the way, was rolled back.
    expect(
      await getDb().menuCategory.count({ where: { organizationId: ctx.organizationId } }),
    ).toBe(categories);
    expect(await item("SALAD")).toBeNull();
  });

  it("is for people who manage the menu", async () => {
    const cashier = (await addMember(ctx, "cashier")).ctx;
    await expectAppError(importMenu(cashier, MENU_TEMPLATE), "FORBIDDEN");
  });
});
