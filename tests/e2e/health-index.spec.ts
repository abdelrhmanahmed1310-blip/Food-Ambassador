import { expect, test } from "@playwright/test";
import { newClient, signUp, uniqueEmail } from "./helpers";

test("Business Health Index: no score without evidence, weights, and the trend (ADR-315)", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { context, page } = await newClient(browser);
  const slug = await signUp(page, {
    name: "Owner",
    email: uniqueEmail("health"),
    organization: "Health Foods",
  });
  await page.goto(`/o/${slug}`);
  // The overview invites the owner to the index (ADR-315).
  await expect(page.getByTestId("overview-health")).toContainText("Business Health Index");
  await page.getByRole("link", { name: "Open the Health Index" }).click();
  await expect(page.getByRole("heading", { name: "Business Health Index" })).toBeVisible();

  // A new organization has too little evidence: no overall score, gaps named.
  await expect(page.getByTestId("health-withheld")).toBeVisible();
  await expect(page.getByTestId("health-measures")).toContainText("No food safety records");
  await expect(page.getByTestId("health-measures")).toContainText("No sales");
  await expect(page.getByTestId("health-recommendations")).toContainText("Start recording");
  await expect(page.getByTestId("health-method")).toContainText("not industry benchmarks");

  // Weights must add up to 100 over the dimensions that apply.
  await page.getByLabel("Digital maturity (%)").fill("10");
  await page.getByRole("button", { name: "Save weights" }).click();
  await expect(
    page.getByText("The weights of the dimensions that apply must add up to 100."),
  ).toBeVisible();
  await page.getByLabel("Digital maturity (%)").fill("5");
  await page.getByLabel("Your food cost target (% of net sales, empty: none)").fill("30");
  await page.getByRole("button", { name: "Save weights" }).click();
  await expect(page.getByText("Changes saved.")).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Your food cost target (% of net sales, empty: none)")).toHaveValue(
    "30",
  );

  // Today's score joins the trend.
  await page.getByRole("button", { name: "Save today's score" }).click();
  await expect(page.getByTestId("health-trend")).toBeVisible();
  await expect(page.getByTestId("health-trend").locator("tr")).toHaveCount(1);
  // The tab sits beside the overview and the AI Control Tower.
  await page.goto(`/o/${slug}/control-tower`);
  await page.getByRole("link", { name: "Health Index" }).first().click();
  await expect(page.getByRole("heading", { name: "Business Health Index" })).toBeVisible();
  await context.close();
});
