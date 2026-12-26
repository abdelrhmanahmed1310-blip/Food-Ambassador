import { expect, test } from "@playwright/test";
import { newClient, signUp, uniqueEmail } from "./helpers";

test("lab nutrition: a product sample's nutrient results become its nutrition values, to be verified (ADR-312)", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { context, page } = await newClient(browser);
  const slug = await signUp(page, {
    name: "Owner",
    email: uniqueEmail("labnutrition"),
    organization: "Lab Nutrition Foods",
  });
  await page.goto(`/o/${slug}/branches/new`);
  await page.getByLabel("Code", { exact: true }).fill("CK-01");
  await page.getByLabel("Name", { exact: true }).fill("Central kitchen");
  await page.getByRole("button", { name: "Create" }).click();
  await page.goto(`/o/${slug}/catalog/products/new`);
  await page.getByLabel("SKU").fill("SAUCE");
  await page.getByLabel("Name (English)").fill("Tomato sauce");
  await page.getByLabel("Base unit").selectOption({ label: "kg — Kilogram" });
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("heading", { name: "Tomato sauce" })).toBeVisible();

  await page.goto(`/o/${slug}/food-safety/lab-samples`);
  await page.getByLabel("Branch").selectOption({ label: "CK-01 — Central kitchen" });
  await page.getByLabel("Sample", { exact: true }).selectOption("PRODUCT");
  await page
    .getByLabel(/^Product/)
    .last()
    .selectOption({ label: "SAUCE — Tomato sauce" });
  await page.getByLabel("What and where").fill("Batch 12 for nutrition analysis");
  await page.getByLabel("Laboratory").fill("City Lab");
  await page.getByRole("button", { name: "Plan sample" }).click();
  await page.getByRole("button", { name: "Mark as sent" }).click();
  await page.getByLabel("Test, row 1").fill("Fat");
  await page.getByLabel("Result as printed, row 1").fill("0.3");
  await page.getByLabel("Number, row 1").fill("0.3");
  await page.getByLabel("Unit, row 1").fill("g/100g");
  await page.getByLabel("Nutrient measured, result 1").selectOption("fat");
  await page.getByLabel("Test, row 2").fill("Sodium");
  await page.getByLabel("Result as printed, row 2").fill("180");
  await page.getByLabel("Number, row 2").fill("180");
  await page.getByLabel("Unit, row 2").fill("mg/100g");
  await page.getByLabel("Nutrient measured, result 2").selectOption("sodium");
  await page.getByRole("button", { name: "Save results" }).click();

  await page.getByRole("button", { name: "Use as nutrition values" }).click();
  await expect(page.getByRole("link", { name: "From a lab sample" })).toBeVisible();
  await expect(page.getByText("Not verified").first()).toBeVisible();
  await context.close();
});
