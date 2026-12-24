import { expect, test } from "@playwright/test";
import { newClient, signUp, uniqueEmail } from "./helpers";

test("risk priority: a critical issue is P1 with response targets the organization sets (ADR-301)", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { context, page } = await newClient(browser);
  const slug = await signUp(page, {
    name: "Owner",
    email: uniqueEmail("priority"),
    organization: "Priority Foods",
  });
  await page.goto(`/o/${slug}/branches/new`);
  await page.getByLabel("Code", { exact: true }).fill("CAI-01");
  await page.getByLabel("Name", { exact: true }).fill("Cairo");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("heading", { name: "Cairo" })).toBeVisible();

  await page.goto(`/o/${slug}/food-safety/non-conformances`);
  await page.getByLabel("Branch").selectOption({ label: "CAI-01 — Cairo" });
  await page.getByLabel("Severity").selectOption("CRITICAL");
  await page.getByLabel("Title").fill("Glass in the prep area");
  await page.getByLabel("Description").fill("Broken jar near the salad station");
  await page.getByRole("button", { name: "Raise" }).click();
  await expect(page.getByText("P1 · Critical")).toBeVisible();
  await expect(page.getByTestId("nc-targets")).toContainText("Respond by");
  await expect(page.getByTestId("nc-targets")).toContainText("Resolve by");

  // The organization's own targets, checked.
  await page.goto(`/o/${slug}/food-safety/non-conformances`);
  await expect(page.getByText("P1 · Critical").first()).toBeVisible();
  const p1 = page.locator('[data-priority="P1"]');
  await p1.getByLabel("Respond within (hours)").fill("48");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(
    page.getByText("The time to respond must fit within the time to resolve."),
  ).toBeVisible();
  await p1.getByLabel("Respond within (hours)").fill("2");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Response targets saved.")).toBeVisible();
  await page.reload();
  await expect(
    page.locator('[data-priority="P1"]').getByLabel("Respond within (hours)"),
  ).toHaveValue("2");
  await context.close();
});
