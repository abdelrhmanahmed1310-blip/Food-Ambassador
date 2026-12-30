import { expect, test } from "@playwright/test";
import { newClient, signUp, uniqueEmail } from "./helpers";

test("profitability: no plan without sales, and an investment case's payback (ADR-321)", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { context, page } = await newClient(browser);
  const slug = await signUp(page, {
    name: "Owner",
    email: uniqueEmail("profit"),
    organization: "Profit Foods",
  });
  await page.goto(`/o/${slug}/branches/new`);
  await page.getByLabel("Code", { exact: true }).fill("CAI");
  await page.getByLabel("Name", { exact: true }).fill("Cairo");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("heading", { name: "Cairo" })).toBeVisible();

  // Reached from the P&L's tabs.
  await page.goto(`/o/${slug}/finance/pnl`);
  await page.getByTestId("process-tabs").getByRole("link", { name: "Profitability" }).click();
  await expect(page.getByRole("heading", { name: "Profitability" })).toBeVisible();
  // No sales yet: nothing is invented to plan from.
  await expect(page.getByTestId("profit-no-sales")).toBeVisible();
  await expect(page.getByRole("button", { name: "Add scenario" })).toHaveCount(0);

  await page.getByLabel("Investment", { exact: true }).fill("New oven");
  await page.getByLabel("Amount invested").fill("24000");
  await page.getByLabel("Monthly profit change").fill("1000");
  await page.getByLabel("Months to assess").fill("36");
  await page.getByRole("button", { name: "Add investment case" }).click();
  await expect(page.getByTestId("investments")).toContainText("New oven");
  await expect(page.getByTestId("investments")).toContainText("24 months");
  await expect(page.getByTestId("investments")).toContainText("50% over 36 months");
  await context.close();
});
