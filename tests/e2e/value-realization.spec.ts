import { expect, test } from "@playwright/test";
import { newClient, signUp, uniqueEmail } from "./helpers";

test("Value Realization: an estimated initiative, apart from validated value, and the PDF report (ADR-322)", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { context, page } = await newClient(browser);
  const slug = await signUp(page, {
    name: "Owner",
    email: uniqueEmail("value"),
    organization: "Value Foods",
  });
  // A tab beside the overview.
  await page.goto(`/o/${slug}/control-tower`);
  await page.getByRole("link", { name: "Value Realization" }).first().click();
  await expect(page.getByRole("heading", { name: "Value Realization" })).toBeVisible();
  await expect(
    page.getByText("Three kinds of value are shown apart and never added together"),
  ).toBeVisible();
  await expect(page.getByTestId("value-fees")).toContainText("No subscription charges recorded");

  const today = new Date().toISOString().slice(0, 10);
  await page.getByLabel("Initiative", { exact: true }).fill("New dairy supplier");
  await page.getByLabel("Category").selectOption("PROCUREMENT");
  await page.getByLabel("Expected benefit a month").fill("2500");
  await page.getByLabel("Status").selectOption("ACTIVE");
  await page.getByLabel("Started").last().fill(today);
  await page.getByRole("button", { name: "Add initiative" }).click();
  await expect(page.getByTestId("value-initiatives")).toContainText("New dairy supplier");
  await expect(page.getByTestId("value-initiatives")).toContainText("Estimated");
  await expect(page.getByTestId("value-estimated")).toContainText("2,500");
  // Not validated: its author cannot validate it, and validated value stays empty.
  await expect(page.getByTestId("value-validated")).toContainText("—");
  await expect(page.getByRole("button", { name: "Validate" })).toHaveCount(0);

  const res = await page.request.get(`/o/${slug}/value/pdf?period=${today.slice(0, 4)}`);
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toContain("application/pdf");
  await context.close();
});
