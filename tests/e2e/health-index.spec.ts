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

test("Health Index self-assessment: answers become a self-assessed measure and priority actions (ADR-316)", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { context, page } = await newClient(browser);
  const slug = await signUp(page, {
    name: "Owner",
    email: uniqueEmail("selfassess"),
    organization: "Self Foods",
  });
  await page.goto(`/o/${slug}/health-index`);
  await page.getByRole("link", { name: "Answer or update the self-assessment" }).click();
  await expect(page.getByRole("heading", { name: "Health Index self-assessment" })).toBeVisible();
  await expect(
    page.getByText("These are good-practice questions, not legal requirements."),
  ).toBeVisible();
  await expect(page.getByTestId("assessment-progress")).toContainText("0 of 32 questions answered");

  const haccp = page.getByTestId("question-FS_HACCP_PLAN");
  await haccp.getByLabel("How far it is in place").selectOption("4");
  await haccp.getByLabel("What backs this answer").fill("Plan reviewed in March");
  await page
    .getByTestId("question-FS_RECALL_TESTED")
    .getByLabel("How far it is in place")
    .selectOption("0");
  await page.getByRole("button", { name: "Save answers" }).click();
  await expect(page.getByText("2 answers saved.")).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("assessment-progress")).toContainText("2 of 32 questions answered");
  await expect(haccp).toContainText("Answered by Owner");

  await page.getByRole("link", { name: "Back to the Health Index" }).click();
  // Food safety: self-assessed (4 and 0 → 50 %), apart from the records.
  const foodSafety = page.getByTestId("health-dimensions").locator("tr").first();
  await expect(foodSafety).toContainText("50%");
  await expect(page.getByTestId("health-measures")).toContainText("Self-assessed");
  await expect(page.getByTestId("health-recommendations")).toContainText(
    "Put in place: A recall and withdrawal procedure exists",
  );
  await context.close();
});
