import { expect, test } from "@playwright/test";
import { newClient, signUp, uniqueEmail } from "./helpers";

test("CAPA record: containment, 5 Whys, preventive action and the P1 closure checklist (ADR-302)", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { context, page } = await newClient(browser);
  const slug = await signUp(page, {
    name: "Owner",
    email: uniqueEmail("capa"),
    organization: "Capa Foods",
  });
  await page.goto(`/o/${slug}/branches/new`);
  await page.getByLabel("Code", { exact: true }).fill("CAI-01");
  await page.getByLabel("Name", { exact: true }).fill("Cairo");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("heading", { name: "Cairo" })).toBeVisible();

  await page.goto(`/o/${slug}/food-safety/non-conformances`);
  await page.getByLabel("Branch").selectOption({ label: "CAI-01 — Cairo" });
  await page.getByLabel("Severity").selectOption("CRITICAL");
  await page.getByLabel("Title").fill("Walk-in at 9 °C");
  await page.getByLabel("Description").fill("Door left open overnight");
  await page.getByRole("button", { name: "Raise" }).click();
  await expect(page.getByText("P1 · Critical")).toBeVisible();
  const checklist = page.getByTestId("closure-checklist");
  await expect(checklist.locator('[data-check="NO_CONTAINMENT"]')).toHaveAttribute(
    "data-ok",
    "false",
  );

  await page.getByLabel(/^Containment taken at once/).fill("Stock moved and held");
  await page.getByLabel(/^Containment taken at once/).press("Enter");
  await expect(page.getByTestId("nc-containment")).toContainText("Stock moved and held");

  await page.getByLabel("Why 1").fill("The fridge was warm");
  await page.getByLabel("Why 2").fill("The door stayed open");
  await page.getByLabel("Why 3").fill("The door closer was broken");
  await page
    .getByLabel("Root cause", { exact: true })
    .fill("Door closers are not on the maintenance plan");
  await page.getByRole("button", { name: "Save" }).nth(1).click();
  await expect(page.getByTestId("nc-rca")).toContainText("5 Whys");
  await expect(page.getByTestId("nc-rca")).toContainText("The door closer was broken");

  await page.getByLabel("Action").fill("Add door closers to the monthly maintenance plan");
  await page.getByLabel("Type").selectOption("PREVENTIVE");
  await page.getByRole("button", { name: "Add action" }).click();
  await expect(page.getByTestId("corrective-action")).toContainText("Preventive");

  await expect(checklist.locator('[data-check="NO_CONTAINMENT"]')).toHaveAttribute(
    "data-ok",
    "true",
  );
  await expect(checklist.locator('[data-check="NO_ROOT_CAUSE"]')).toHaveAttribute(
    "data-ok",
    "true",
  );
  await expect(checklist.locator('[data-check="NO_PREVENTIVE_ACTION"]')).toHaveAttribute(
    "data-ok",
    "false",
  );
  // No way to close it yet, and never directly.
  await expect(page.getByRole("button", { name: "Request closure" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Close", exact: true })).toHaveCount(0);
  await context.close();
});
