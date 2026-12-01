import { expect, test } from "@playwright/test";
import { newClient } from "./helpers";
import { openTill } from "./pos-setup";

/** HH:MM in Cairo (the sign-up default), `minutes` from now. */
const cairo = (minutes: number) =>
  new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Cairo",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(Date.now() + minutes * 60_000));

test("a menu category sold only during its hours is hidden at the till outside them (ADR-204)", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const { context, page } = await newClient(browser);
  const slug = await openTill(page, "selling-hours");

  // Drinks only in hours that start in two hours.
  const setHours = async (from: number, to: number) => {
    await page.goto(`/o/${slug}/menu`);
    const edit = page.locator("details").filter({ hasText: "Edit category" });
    await edit.getByText("Edit category").click();
    await edit.getByLabel("Shown on menu boards from").fill(cairo(from));
    await edit.getByLabel("until").fill(cairo(to));
    await edit.getByRole("checkbox", { name: "Sell only during these hours" }).check();
    await edit.getByRole("button", { name: "Save" }).click();
    await expect(
      page.getByText(`On menu boards and on sale ${cairo(from)}–${cairo(to)} only.`),
    ).toBeVisible();
  };
  await setHours(120, 180);

  await page.goto(`/o/${slug}/pos`);
  await page.getByRole("link", { name: "TILL1" }).click();
  await page.getByRole("link", { name: "Open till" }).click();
  await expect(page.getByRole("button", { name: /Cola/ })).toHaveCount(0);

  // In hours, Cola is on sale again.
  await setHours(-60, 60);
  await page.goto(`/o/${slug}/pos`);
  await page.getByRole("link", { name: "TILL1" }).click();
  await page.getByRole("link", { name: "Open till" }).click();
  await page.getByRole("button", { name: /Cola/ }).first().click();
  await expect(page.getByTestId("till-total")).toHaveText(/EGP\s?25\.00/);
  await context.close();
});
