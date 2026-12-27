import { expect, test } from "@playwright/test";
import { newClient, signUp, uniqueEmail } from "./helpers";

test("regulatory requirements: entered from a source, unverified until someone else checks it, linked to a control (ADR-310)", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { context, page } = await newClient(browser);
  const slug = await signUp(page, {
    name: "Owner",
    email: uniqueEmail("requirements"),
    organization: "Rules Foods",
  });
  // A checklist to link as the control.
  await page.goto(`/o/${slug}/food-safety/checklists`);
  await page.getByLabel("Name").fill("Label check before release");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("heading", { name: "Label check before release" })).toBeVisible();

  // Regulatory Intelligence › Requirements & labels (ADR-316).
  await page.goto(`/o/${slug}`);
  const nav = page.getByRole("navigation", { name: "Main" });
  await nav.locator("summary", { hasText: /^Regulatory Intelligence$/ }).click();
  await nav.getByRole("link", { name: "Requirements & labels" }).click();
  await expect(page.getByText("Nothing here is supplied by the system.")).toBeVisible();
  await page.getByLabel("Code").fill("XX-LAB-01");
  await page.getByLabel("Jurisdiction").fill("SA");
  await page.getByLabel("Authority").fill("Example Food Authority");
  await page.getByLabel("Category").selectOption("LABELLING");
  await page.getByLabel("Title", { exact: true }).fill("Bilingual labels");
  await page
    .getByLabel("Requirement", { exact: true })
    .fill("Labels carry the listed details in Arabic.");
  await page.getByLabel("Source document").fill("Example labelling regulation");
  await page.getByLabel("Article or clause").fill("Art. 4.1");
  await page.getByRole("button", { name: "Add requirement" }).click();

  await expect(page.getByRole("heading", { name: "XX-LAB-01 — Bilingual labels" })).toBeVisible();
  await expect(page.getByText("Not verified", { exact: true }).first()).toBeVisible();
  await expect(page.getByTestId("requirement-source")).toContainText(
    "Example labelling regulation, Art. 4.1",
  );
  // Its author cannot verify it.
  await expect(
    page.getByText("Someone other than the person who entered or last changed it must verify it."),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Verify against the source" })).toHaveCount(0);

  await page.getByLabel("Control").selectOption({ label: "Label check before release" });
  await page.getByRole("button", { name: "Link control" }).click();
  await expect(page.getByTestId("requirement-links")).toContainText("Label check before release");
  // A label check on the labelling requirement (ADR-311).
  await page.getByLabel("Check", { exact: true }).selectOption("NUTRIENT_DECLARED");
  await page.getByLabel("Nutrient", { exact: true }).selectOption("salt");
  await page.getByRole("button", { name: "Add check" }).click();
  await expect(page.getByTestId("label-rules")).toContainText("Nutrient declared: Salt");
  await context.close();
});
