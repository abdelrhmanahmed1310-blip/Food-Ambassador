import { expect, test } from "@playwright/test";
import { newClient, signUp, uniqueEmail } from "./helpers";

test("audit templates: weighted questions, a knock-out, a scored audit (ADR-307)", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const { context, page } = await newClient(browser);
  const slug = await signUp(page, {
    name: "Owner",
    email: uniqueEmail("audit-tpl"),
    organization: "Audit Foods",
  });
  await page.goto(`/o/${slug}/branches/new`);
  await page.getByLabel("Code", { exact: true }).fill("CAI-01");
  await page.getByLabel("Name", { exact: true }).fill("Cairo");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("heading", { name: "Cairo" })).toBeVisible();

  await page.goto(`/o/${slug}/food-safety/audits`);
  await page.getByRole("link", { name: "Audit templates" }).click();
  await page.getByLabel("Code").fill("HYG-M");
  await page.getByLabel("Name", { exact: true }).fill("Monthly hygiene");
  await page.getByLabel("Pass mark (%)").fill("80");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("heading", { name: "HYG-M — Monthly hygiene" })).toBeVisible();

  const add = async (section: string, text: string, weight: string, critical = false) => {
    await page.getByLabel("Section").fill(section);
    await page.getByLabel("Question", { exact: true }).fill(text);
    await page.getByLabel("Weight").fill(weight);
    if (critical) await page.getByLabel(/Knock-out question/).check();
    await page.getByRole("button", { name: "Add question" }).click();
    await expect(page.getByTestId("template-questions").getByText(text)).toBeVisible();
  };
  await add("Hygiene", "Hand-wash stations stocked", "3");
  await add("Hygiene", "Floors clean", "1");
  await add("Pests", "No sign of pests", "1", true);

  await page.goto(`/o/${slug}/food-safety/audits`);
  await page.getByLabel("Branch").selectOption({ label: "CAI-01 — Cairo" });
  await page.getByLabel("Type", { exact: true }).selectOption("INTERNAL");
  await page.getByLabel("Auditor").fill("QA lead");
  await page.getByLabel("Scope").fill("Kitchen");
  await page.getByLabel("Audit template").selectOption({ label: "HYG-M — Monthly hygiene" });
  await page.getByRole("button", { name: "Plan audit" }).click();
  await expect(page.getByTestId("audit-score")).toContainText("No score yet");

  const answer = async (question: string, value: "Yes" | "No" | "N/A") =>
    page.locator(`[data-question="${question}"]`).getByLabel(value, { exact: true }).check();
  await answer("Hand-wash stations stocked", "Yes");
  await answer("Floors clean", "No");
  await answer("No sign of pests", "Yes");
  await page.getByRole("button", { name: "Save answers" }).click();
  await expect(page.getByText("Answers saved.")).toBeVisible();
  await expect(page.getByTestId("audit-score")).toContainText("80.00%");
  await expect(page.getByTestId("audit-score")).toContainText("Pass");

  await page.getByRole("button", { name: "Complete audit" }).click();
  await expect(page.getByText("80.00% — pass").first()).toBeVisible();
  // The "no" became a minor finding with its non-conformance.
  await expect(page.getByRole("link", { name: /^NC-/ })).toBeVisible();
  await context.close();
});
