import { expect, test } from "@playwright/test";
import { newClient, signUp, uniqueEmail } from "./helpers";

test("Regulatory Intelligence: effective date and limitations, search, gaps and the action plan (ADR-317)", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { context, page } = await newClient(browser);
  const slug = await signUp(page, {
    name: "Owner",
    email: uniqueEmail("regcenter"),
    organization: "Reg Foods",
  });

  // Enter a requirement from its source, with when it applies and what it leaves out.
  await page.goto(`/o/${slug}/food-safety/requirements`);
  await page.getByLabel("Code").fill("EG-HYG-01");
  await page.getByLabel("Jurisdiction").fill("EG");
  await page.getByLabel("Authority").fill("Example Food Authority");
  await page.getByLabel("Category").selectOption("HYGIENE");
  await page.getByLabel("Title", { exact: true }).fill("Hand washing stations");
  await page
    .getByLabel("Requirement", { exact: true })
    .fill("Hand washing stations are available in food areas.");
  await page.getByLabel("Source document").fill("Example hygiene regulation");
  await page.getByLabel("Article or clause").fill("Art. 9");
  await page.getByLabel("Effective from").fill("2026-01-01");
  await page.getByLabel("Limitations").fill("Does not cover mobile kiosks.");
  await page.getByRole("button", { name: "Add requirement" }).click();
  await expect(page.getByTestId("requirement-effective")).toHaveText("Jan 1, 2026");
  await expect(page.getByTestId("requirement-limitations")).toHaveText(
    "Does not cover mobile kiosks.",
  );

  // The center: a tab beside the library.
  await page
    .getByTestId("process-tabs")
    .getByRole("link", { name: "Regulatory Intelligence" })
    .click();
  await expect(page.getByRole("heading", { name: "Regulatory Intelligence" })).toBeVisible();
  await expect(page.getByTestId("regulatory-notice")).toContainText("nothing here is legal advice");
  await page.getByLabel("Search code, title, text, authority or source").fill("kiosks");
  await page.getByRole("button", { name: "Search" }).click();
  await expect(page.getByTestId("regulatory-results")).toContainText(
    "EG-HYG-01 — Hand washing stations",
  );
  await expect(page.getByTestId("regulatory-results")).toContainText("effective Jan 1, 2026");
  await expect(page.getByTestId("regulatory-results")).toContainText(
    "Does not cover mobile kiosks.",
  );

  // Its gap goes into the action plan, and is closed with a note.
  const gap = page.getByTestId("gap-NOT_VERIFIED");
  await expect(gap).toContainText("Not verified");
  await gap.getByRole("button", { name: "Add to action plan" }).click();
  // The gap now points to the plan instead of offering the form again.
  await expect(page.getByTestId("gap-NOT_VERIFIED")).toContainText("In the action plan.");
  const plan = page.getByTestId("regulatory-actions");
  await expect(plan).toContainText("Verify EG-HYG-01 against its source");
  await plan.getByLabel("What was done, or why it was cancelled").fill("Verified by the QA lead");
  await plan.getByRole("button", { name: "Close action" }).click();
  await expect(page.getByTestId("regulatory-actions")).toContainText("Verified by the QA lead");
  await expect(page.getByTestId("regulatory-actions")).toContainText("Done");
  await expect(page.getByTestId("regulatory-changes")).toContainText("Added EG-HYG-01");
  await context.close();
});
