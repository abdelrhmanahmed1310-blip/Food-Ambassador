import { expect, test, type Page } from "@playwright/test";
import { newClient, signUp, uniqueEmail } from "./helpers";

async function start(page: Page, label: string) {
  return signUp(page, { name: "Owner", email: uniqueEmail(label), organization: `${label} Foods` });
}

test("product specification: details, tested parameters, approval by someone else (ADR-318)", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { context, page } = await newClient(browser);
  const slug = await start(page, "specs");
  await page.goto(`/o/${slug}/catalog/products/new`);
  await page.getByLabel("SKU").fill("LABNEH");
  await page.getByLabel("Name (English)").fill("Labneh");
  await page.getByLabel("Base unit").selectOption({ label: "kg — Kilogram" });
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("heading", { name: "Labneh" })).toBeVisible();

  await page.goto(`/o/${slug}/food-safety/specifications`);
  await page.getByLabel("Product").selectOption({ label: "LABNEH — Labneh" });
  await page.getByRole("button", { name: "Start specification" }).click();
  await expect(page.getByRole("heading", { name: "LABNEH — Labneh" })).toBeVisible();
  await expect(
    page.getByText(
      "Someone other than the person who wrote or last changed this draft approves it.",
    ),
  ).toBeVisible();
  // A validated shelf life needs its evidence.
  await page.getByLabel("Shelf life (days)").fill("21");
  await page.getByLabel("How the shelf life was set").selectOption("VALIDATED");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("A validated shelf life needs its evidence.")).toBeVisible();
  await page.getByLabel("Shelf-life evidence").fill("Shelf-life study SL-03");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Changes saved.").first()).toBeVisible();

  await page.getByLabel("Category").selectOption("MICRO");
  await page.getByLabel("Parameter", { exact: true }).fill("Listeria monocytogenes");
  await page.getByLabel("Target or criterion").fill("absent in 25 g");
  await page.getByRole("button", { name: "Add parameter" }).click();
  await expect(page.getByTestId("spec-parameters")).toContainText("Listeria monocytogenes");
  await expect(page.getByTestId("spec-parameters")).toContainText("absent in 25 g");
  // Its author sees no approve button.
  await expect(page.getByRole("button", { name: "Approve specification" })).toHaveCount(0);
  await context.close();
});

test("pest control: a device, a sighting, and a non-conformance raised on request (ADR-319)", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { context, page } = await newClient(browser);
  const slug = await start(page, "pest");
  await page.goto(`/o/${slug}/branches/new`);
  await page.getByLabel("Code", { exact: true }).fill("CAI");
  await page.getByLabel("Name", { exact: true }).fill("Cairo");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("heading", { name: "Cairo" })).toBeVisible();

  await page.goto(`/o/${slug}/food-safety/pest`);
  await page.getByLabel("Code", { exact: true }).fill("BS-01");
  await page.getByLabel("Type").selectOption("BAIT_STATION");
  await page.getByLabel("Location").fill("Dry store, north wall");
  await page.getByRole("button", { name: "Add device" }).click();
  await expect(page.getByTestId("pest-devices")).toContainText("CAI · BS-01");
  await expect(page.getByTestId("pest-due")).toContainText("never checked");

  await page.getByLabel("Branch (for a sighting)").selectOption({ label: "CAI — Cairo" });
  await page.getByLabel("Activity", { exact: true }).selectOption("HIGH");
  await page.getByLabel("Pest", { exact: true }).selectOption("RODENT");
  await page.getByLabel("Note").fill("Droppings by the oven");
  await page.getByRole("button", { name: "Record" }).click();
  await expect(page.getByTestId("pest-checks")).toContainText("sighting");
  await expect(page.getByTestId("pest-summary")).toContainText("High");
  await page
    .getByTestId("pest-checks")
    .getByRole("button", { name: "Raise non-conformance" })
    .click();
  await expect(page.getByRole("heading", { name: /Pest activity/ })).toBeVisible();
  await context.close();
});

test("food fraud assessment: a threat scored on the stated matrix (ADR-320)", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { context, page } = await newClient(browser);
  const slug = await start(page, "fraud");
  await page.goto(`/o/${slug}/food-safety/vulnerability`);
  await page.getByLabel("Type").selectOption("FRAUD");
  await page.getByLabel("Assessment").fill("Olive oil");
  await page.getByLabel("Scope").fill("Extra virgin olive oil from two suppliers");
  await page.getByRole("button", { name: "Create assessment" }).click();
  await expect(page.getByRole("heading", { name: "Olive oil" })).toBeVisible();
  await expect(page.getByText("This is the app's default matrix")).toBeVisible();
  await page.getByLabel("Threat").selectOption("DILUTION");
  await page.getByLabel("Description").fill("Blending with cheaper seed oils");
  await page.getByLabel("Likelihood (1–5)").selectOption("4");
  await page.getByLabel("Impact (1–5)").selectOption("3");
  await page.getByRole("button", { name: "Add threat" }).click();
  await expect(page.getByTestId("assessment-lines")).toContainText("12 · high");
  await expect(page.getByTestId("assessment-lines")).toContainText("Dilution");
  await context.close();
});
