import ExcelJS from "exceljs";
import { expect, test } from "@playwright/test";
import { newClient, signUp, uniqueEmail } from "./helpers";

test("a count filled from its sheet, and the menu from a file (ADR-276, ADR-277)", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { context, page } = await newClient(browser);
  const slug = await signUp(page, {
    name: "Owner",
    email: uniqueEmail("count-menu"),
    organization: "Sheet Foods",
  });
  await page.goto(`/o/${slug}/branches/new`);
  await page.getByLabel("Code", { exact: true }).fill("RYD");
  await page.getByLabel("Name", { exact: true }).fill("Riyadh");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("heading", { name: "Riyadh" })).toBeVisible();
  await page.goto(`/o/${slug}/warehouses/new`);
  await page.getByLabel("Code", { exact: true }).fill("MAIN");
  await page.getByLabel("Name", { exact: true }).fill("Main store");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("heading", { name: "Main store" })).toBeVisible();

  // Products and opening stock by upload.
  await page.goto(`/o/${slug}/catalog/import`);
  const upload = async (section: string, name: string, csv: string, done: string) => {
    const form = page.locator("section", { hasText: section });
    await form.getByLabel("CSV file").setInputFiles({
      name,
      mimeType: "text/csv",
      buffer: Buffer.from(csv),
    });
    await form.getByRole("button", { name: "Validate and import" }).click();
    await expect(form.getByRole("status")).toContainText(done);
  };
  await upload(
    "Import products",
    "products.csv",
    "sku,name_en,type,base_unit\nRICE,Rice,Raw material,kg\nWATER,Water,Finished,each\n",
    "2 rows imported.",
  );
  await upload(
    "Import opening balances",
    "opening.csv",
    "warehouse_code,location_code,sku,lot_code,expires_on,quantity,unit,unit_cost\nMAIN,,RICE,,,10,kg,4\nMAIN,,WATER,,,24,each,1\n",
    "2 rows imported.",
  );

  // A count, its sheet downloaded, filled and uploaded.
  await page.goto(`/o/${slug}/inventory/counts`);
  await page.getByLabel("Warehouse").selectOption({ label: "MAIN — Main store" });
  await page.getByRole("button", { name: "New count" }).click();
  await expect(page.getByRole("heading", { name: /^SC-/ })).toBeVisible();
  const sheetForm = page.locator("section#count-sheet");
  const href = await sheetForm
    .getByRole("link", { name: "Download the count sheet (Excel, with directions)" })
    .getAttribute("href");
  const book = new ExcelJS.Workbook();
  await book.xlsx.load((await (await page.request.get(href!)).body()) as unknown as ArrayBuffer);
  expect(book.worksheets.map((s) => s.name)).toEqual(["Data", "Directions"]);
  const data = book.getWorksheet("Data")!;
  data.eachRow((row, n) => {
    if (n === 1) return;
    row.getCell(7).value = row.getCell(1).value === "RICE" ? "9.5" : "24";
  });
  await sheetForm.getByLabel("CSV file").setInputFiles({
    name: "count.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: Buffer.from(await book.xlsx.writeBuffer()),
  });
  await sheetForm.getByRole("button", { name: "Validate and import" }).click();
  await expect(sheetForm.getByRole("status")).toContainText("2 lines counted.");
  await page.reload();
  await expect(page.getByLabel(/Counted — RICE/)).toHaveValue("9.5");
  // Without the assistant, the photo option says how to get it.
  await expect(page.getByText(/To fill counts from photos/)).toBeVisible();

  // The menu: a product item with prices, from the Menu page's link.
  await page.goto(`/o/${slug}/menu`);
  await page.getByRole("link", { name: "Import menu items and prices" }).click();
  await upload(
    "Import menu items and prices",
    "menu.csv",
    "item_code,name,category,sku,price_dine_in,price_takeaway\nWATER,Water,Drinks,WATER,3,3\n",
    "1 item added, 2 prices, 1 new category.",
  );
  await page.goto(`/o/${slug}/menu`);
  await expect(page.getByText("Drinks")).toBeVisible();
  await context.close();
});

test("employees, business customers and guests by upload (ADR-278, ADR-279)", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const { context, page } = await newClient(browser);
  const slug = await signUp(page, {
    name: "Owner",
    email: uniqueEmail("people-import"),
    organization: "People Foods",
  });
  await page.goto(`/o/${slug}/branches/new`);
  await page.getByLabel("Code", { exact: true }).fill("RYD");
  await page.getByLabel("Name", { exact: true }).fill("Riyadh");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("heading", { name: "Riyadh" })).toBeVisible();

  // Employees: the template workbook uploaded as it is (phones keep their "+").
  await page.goto(`/o/${slug}/hr/employees`);
  await page.getByRole("link", { name: "Import employees" }).click();
  const employees = page.locator("section#employees");
  const href = await employees
    .getByRole("link", { name: "Download template (Excel, with directions)" })
    .getAttribute("href");
  const book = new ExcelJS.Workbook();
  await book.xlsx.load((await (await page.request.get(href!)).body()) as unknown as ArrayBuffer);
  expect(String(book.getWorksheet("Data")!.getRow(2).getCell(12).value)).toBe("+966500000001");
  await employees.getByLabel("CSV file").setInputFiles({
    name: "employees.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: Buffer.from(await book.xlsx.writeBuffer()),
  });
  await employees.getByRole("button", { name: "Validate and import" }).click();
  await expect(employees.getByRole("status")).toContainText("2 rows imported.");
  await page.goto(`/o/${slug}/hr/employees`);
  await expect(page.getByText("Omar")).toBeVisible();

  // Guests, with a duplicate phone first to see the error.
  await page.goto(`/o/${slug}/pos/customers`);
  await page.getByRole("link", { name: "Import guests" }).click();
  const guests = page.locator("section#guests");
  const upload = async (csv: string) => {
    await guests.getByLabel("CSV file").setInputFiles({
      name: "guests.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(csv),
    });
    await guests.getByRole("button", { name: "Validate and import" }).click();
  };
  await upload("name,phone,marketing_consent\nNora,0500000010,yes\nNora 2,+966500000010,\n");
  await expect(
    guests.getByText("This phone number appears more than once in the file.").first(),
  ).toBeVisible();
  await upload("name,phone,marketing_consent\nNora,0500000010,yes\n");
  await expect(guests.getByRole("status")).toContainText("1 row imported.");
  await context.close();
});

test("set-up lists by upload: warehouses and their locations (ADR-280)", async ({ browser }) => {
  test.setTimeout(60_000);
  const { context, page } = await newClient(browser);
  const slug = await signUp(page, {
    name: "Owner",
    email: uniqueEmail("setup-import"),
    organization: "Setup Foods",
  });
  await page.goto(`/o/${slug}/branches/new`);
  await page.getByLabel("Code", { exact: true }).fill("RYD");
  await page.getByLabel("Name", { exact: true }).fill("Riyadh");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("heading", { name: "Riyadh" })).toBeVisible();

  await page.goto(`/o/${slug}/warehouses`);
  // With no warehouses yet, the empty list offers the same buttons.
  await page.getByRole("link", { name: "Import warehouses and locations" }).first().click();
  for (const [id, csv] of [
    ["warehouses", "branch_code,code,name,type\nRYD,MAIN,Main store,MAIN\n"],
    [
      "locations",
      "warehouse_code,code,name,temperature_zone\nMAIN,CHILL-1,Walk-in chiller,Fridge\n",
    ],
  ]) {
    const form = page.locator(`section#${id}`);
    await form.getByLabel("CSV file").setInputFiles({
      name: `${id}.csv`,
      mimeType: "text/csv",
      buffer: Buffer.from(csv),
    });
    await form.getByRole("button", { name: "Validate and import" }).click();
    await expect(form.getByRole("status")).toContainText("1 row imported.");
  }
  await page.goto(`/o/${slug}/warehouses`);
  await page.getByRole("link", { name: "Main store" }).click();
  await expect(page.getByText("Walk-in chiller")).toBeVisible();
  await context.close();
});

test("temperature logs by upload; photo reading only with the assistant (ADR-281, ADR-282)", async ({
  browser,
}) => {
  test.setTimeout(60_000);
  const { context, page } = await newClient(browser);
  const slug = await signUp(page, {
    name: "Owner",
    email: uniqueEmail("templog"),
    organization: "Log Foods",
  });
  await page.goto(`/o/${slug}/food-safety/records`);
  await page.getByRole("link", { name: "Import temperature logs" }).click();
  const form = page.locator("section#templog");
  await form.getByLabel("CSV file").setInputFiles({
    name: "log.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      "branch_code,checkpoint_code,date,time,value_celsius\nNOPE,FR-01,2026-12-15,08:00,3.5\n",
    ),
  });
  await form.getByRole("button", { name: "Validate and import" }).click();
  await expect(form.getByText("Unknown branch code.").first()).toBeVisible();
  // Without the assistant, the photo readers are not offered.
  await expect(
    page.getByRole("heading", { name: "Read a paper temperature log from a photo" }),
  ).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Read a printed menu from a photo" })).toHaveCount(
    0,
  );
  await context.close();
});
