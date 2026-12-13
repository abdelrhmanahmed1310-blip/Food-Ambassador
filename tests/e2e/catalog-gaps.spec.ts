import { expect, test } from "@playwright/test";
import { newClient, signUp, uniqueEmail } from "./helpers";

test("catalog gaps: products without a category, put in one together (ADR-251)", async ({
  browser,
}) => {
  const { context, page } = await newClient(browser);
  const slug = await signUp(page, {
    name: "Owner",
    email: uniqueEmail("catalog-gaps"),
    organization: "Gap Foods",
  });

  // A category, and three products without one.
  await page.goto(`/o/${slug}/catalog/categories`);
  const categories = page
    .locator("form")
    .filter({ has: page.getByRole("button", { name: "Validate and import" }) });
  await categories.locator('input[type="file"]').setInputFiles({
    name: "categories.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("code,name,name_ar,parent_code\nDRY,Dry goods,مواد جافة,\n"),
  });
  await categories.getByRole("button", { name: "Validate and import" }).click();
  await expect(page.getByText("1 category added, 0 updated.")).toBeVisible();

  await page.goto(`/o/${slug}/catalog/import`);
  const products = page.locator("section", { hasText: "Import products" });
  await products.getByLabel("CSV file").setInputFiles({
    name: "products.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      "sku,name_en,type,base_unit\nRICE,Rice,Raw material,kg\nFLOUR,Flour,Raw material,kg\nBOX,Box,Packaging,each\n",
    ),
  });
  await products.getByRole("button", { name: "Validate and import" }).click();
  await expect(products.getByRole("status")).toContainText("3 rows imported.");

  // The products list by gap, as the master data agent links to it.
  await page.goto(`/o/${slug}/catalog/products?gap=NO_CATEGORY`);
  await expect(page.getByRole("link", { name: "Rice" })).toBeVisible();
  const bulk = page.getByTestId("bulk-category");
  await bulk.getByLabel("Category for the selected").selectOption({ label: "DRY — Dry goods" });
  await page.getByLabel("Select RICE").check();
  await page.getByLabel("Select FLOUR").check();
  await page.getByRole("button", { name: "Set category for the selected" }).click();
  await expect(page.getByText("2 products moved to the category.")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("link", { name: "Box" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Rice" })).toHaveCount(0);
  await context.close();
});
