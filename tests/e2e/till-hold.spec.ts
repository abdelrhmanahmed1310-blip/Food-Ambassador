import { expect, test } from "@playwright/test";
import { newClient } from "./helpers";
import { openTill } from "./pos-setup";

test("a manager holds a till: the till says so; releasing lets it sell again (ADR-201)", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const { context, page } = await newClient(browser);
  const slug = await openTill(page, "till-hold");

  // From the register, open the shift and hold it.
  await page.locator('a[href*="/pos/shifts/"]').first().click();
  await expect(page).toHaveURL(/\/pos\/shifts\/[0-9a-f-]{36}$/);
  const shiftUrl = new URL(page.url()).pathname;
  await page.getByLabel("Why").fill("Drawer count check");
  await page.getByRole("button", { name: "Hold the till" }).click();
  await expect(page.getByTestId("shift-held")).toContainText("takes no new orders");
  await expect(page.getByTestId("shift-held")).toContainText("Drawer count check");

  // The till shows the hold and where to count and close.
  await page.goto(`/o/${slug}/pos`);
  await page.getByRole("link", { name: "TILL1" }).click();
  await page.getByRole("link", { name: "Open till" }).click();
  await expect(page.getByTestId("till-held")).toContainText("This till is held");
  await expect(page.getByTestId("till-held")).toContainText("Drawer count check");

  // Released, the till sells again.
  await page.goto(shiftUrl);
  await page.getByRole("button", { name: "Release the hold" }).click();
  await expect(page.getByTestId("shift-held")).toHaveCount(0);
  await page.goto(`/o/${slug}/pos`);
  await page.getByRole("link", { name: "TILL1" }).click();
  await page.getByRole("link", { name: "Open till" }).click();
  await expect(page.getByTestId("till-held")).toHaveCount(0);
  await page.getByRole("button", { name: /Cola/ }).first().click();
  await page.getByRole("button", { name: "Cash", exact: true }).click();
  await page.getByLabel("Cash received").fill("25");
  await page.getByRole("button", { name: "Take payment" }).click();
  await expect(page.getByText(/Order POS-\d{4}-\d+ paid\./)).toBeVisible();
  await context.close();
});
