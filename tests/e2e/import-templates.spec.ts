import ExcelJS from "exceljs";
import { expect, test } from "@playwright/test";
import { newClient, signUp, uniqueEmail } from "./helpers";

test("import templates come as Excel with directions, and the filled workbook uploads (ADR-272)", async ({
  browser,
}) => {
  const { context, page } = await newClient(browser);
  const slug = await signUp(page, {
    name: "Owner",
    email: uniqueEmail("import-templates"),
    organization: "Template Foods",
  });
  await page.goto(`/o/${slug}/catalog/import`);
  const products = page.locator("section", { hasText: "Import products" });

  // The template: a Data tab with the columns and an example, a Directions tab explaining them.
  const href = await products
    .getByRole("link", { name: "Download template (Excel, with directions)" })
    .getAttribute("href");
  const res = await page.request.get(href!);
  expect(res.headers()["content-type"]).toContain("spreadsheetml");
  const book = new ExcelJS.Workbook();
  await book.xlsx.load((await res.body()) as unknown as ArrayBuffer);
  expect(book.worksheets.map((s) => s.name)).toEqual(["Data", "Directions"]);
  const directions = book.getWorksheet("Directions")!;
  const explained: string[] = [];
  directions.eachRow((r) => explained.push(String(r.getCell(1).value ?? "")));
  expect(explained).toEqual(expect.arrayContaining(["sku", "type", "base_unit"]));

  // Filled in like a person would: the example row replaced by two products.
  const data = book.getWorksheet("Data")!;
  data.spliceRows(2, data.rowCount - 1);
  data.addRow(["TPL-RICE", "Rice", "أرز", "Raw material", "kg", "No", "", "Dry", "", ""]);
  data.addRow(["TPL-MILK", "Milk", "", "Raw material", "l", "Lot & expiry", "5", "Fridge", "", ""]);
  await products.getByLabel("CSV file").setInputFiles({
    name: "products-template.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: Buffer.from(await book.xlsx.writeBuffer()),
  });
  await products.getByRole("button", { name: "Validate and import" }).click();
  await expect(products.getByRole("status")).toContainText("2 rows imported.");

  // The plain CSV is still there.
  const csv = await page.request.get(
    (await products.getByRole("link", { name: "or plain CSV" }).getAttribute("href"))!,
  );
  expect(await csv.text()).toContain("sku,name_en,name_ar,type,base_unit");
  await context.close();
});

test("price lists and recipes upload from their templates (ADR-274, ADR-275)", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const { context, page } = await newClient(browser);
  const slug = await signUp(page, {
    name: "Owner",
    email: uniqueEmail("price-recipe-import"),
    organization: "Upload Foods",
  });
  await page.goto(`/o/${slug}/catalog/import`);
  const products = page.locator("section", { hasText: "Import products" });
  await products.getByLabel("CSV file").setInputFiles({
    name: "products.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      "sku,name_en,type,base_unit\nFLOUR,Flour,Raw material,kg\nEGG,Egg,Raw material,each\n",
    ),
  });
  await products.getByRole("button", { name: "Validate and import" }).click();
  await expect(products.getByRole("status")).toContainText("2 rows imported.");

  // A supplier, then its price list from the workbook template.
  await page.goto(`/o/${slug}/suppliers/new`);
  await page.getByLabel("Code", { exact: true }).fill("mill");
  await page.getByLabel("Name", { exact: true }).fill("Mill Co");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("heading", { name: "Mill Co" })).toBeVisible();
  await page.goto(`/o/${slug}/suppliers`);
  await page.getByRole("link", { name: "Import supplier price lists" }).click();
  const prices = page.locator("section#prices");
  const href = await prices
    .getByRole("link", { name: "Download template (Excel, with directions)" })
    .getAttribute("href");
  const book = new ExcelJS.Workbook();
  await book.xlsx.load((await (await page.request.get(href!)).body()) as unknown as ArrayBuffer);
  expect(book.worksheets.map((s) => s.name)).toEqual(["Data", "Directions"]);
  const data = book.getWorksheet("Data")!;
  // Both example rows removed, one at a time (ExcelJS does not remove several at the end at once).
  for (let r = data.rowCount; r >= 2; r--) data.spliceRows(r, 1);
  data.addRow(["MILL", "FLOUR", "kg", "4.25", "FL-55", "2", "", "yes"]);
  await prices.getByLabel("CSV file").setInputFiles({
    name: "prices.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: Buffer.from(await book.xlsx.writeBuffer()),
  });
  await prices.getByRole("button", { name: "Validate and import" }).click();
  await expect(prices.getByRole("status")).toContainText("1 supplier product added");

  // Recipes: a CSV with one dish; a wrong row first, to see the error.
  await page.goto(`/o/${slug}/recipes`);
  await page.getByRole("link", { name: "Import recipes" }).click();
  const recipes = page.locator("section#recipes");
  const head =
    "recipe_code,recipe_name,recipe_name_ar,type,yield_quantity,yield_unit,portions,status,ingredient,ingredient_type,quantity,unit,waste_percent,note\n";
  await recipes.getByLabel("CSV file").setInputFiles({
    name: "recipes.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(head + "CREPE,Crepe,,DISH,4,each,4,,GHOST,,1,kg,,\n"),
  });
  await recipes.getByRole("button", { name: "Validate and import" }).click();
  await expect(
    recipes.getByText(/“GHOST” is neither a product SKU nor a recipe code/).first(),
  ).toBeVisible();
  await recipes.getByLabel("CSV file").setInputFiles({
    name: "recipes.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      head + "CREPE,Crepe,,DISH,4,each,4,,FLOUR,,250,g,,\nCREPE,,,,,,,,EGG,,2,each,,\n",
    ),
  });
  await recipes.getByRole("button", { name: "Validate and import" }).click();
  await expect(recipes.getByRole("status")).toContainText(
    "1 recipe with 2 ingredient lines imported; 1 activated.",
  );
  await context.close();
});
