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
