import { expect, test } from "@playwright/test";
import { newClient, signUp, uniqueEmail } from "./helpers";

test("navigation follows the Food Business OS sections, and the theme can be chosen (ADR-316)", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const { context, page } = await newClient(browser);
  await page.setViewportSize({ width: 1440, height: 900 });
  const slug = await signUp(page, {
    name: "Owner",
    email: uniqueEmail("navtheme"),
    organization: "Nav Foods",
  });
  await page.goto(`/o/${slug}`);
  const menu = page.getByRole("navigation").first();
  for (const section of [
    "Command Center",
    "AI Agents",
    "Food Safety & Quality",
    "Regulatory Intelligence",
    "Supply Chain & Procurement",
    "Commercial & Finance",
    "Value Realization",
    "Tasks & Approvals",
    "Integrations",
  ])
    await expect(menu.getByText(section, { exact: true })).toBeVisible();
  // Pages keep their addresses: the requirements library opens from its new section.
  await page.goto(`/o/${slug}/food-safety/requirements`);
  await expect(page.getByRole("heading", { name: "Regulatory requirements" })).toBeVisible();

  const html = page.locator("html");
  await expect(html).not.toHaveAttribute("data-theme", /.+/);
  await page.getByRole("button", { name: "Dark", exact: true }).click();
  await expect(html).toHaveAttribute("data-theme", "dark");
  await expect(page.getByRole("button", { name: "Dark", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.reload();
  await expect(html).toHaveAttribute("data-theme", "dark");
  // The dark tokens apply even though the browser itself asks for light.
  const background = () =>
    page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue("--background").trim(),
    );
  expect(await background()).toBe("#0f0f0f");
  await page.getByRole("button", { name: "Use the device's setting" }).click();
  await expect(html).not.toHaveAttribute("data-theme", /.+/);
  expect(await background()).toBe("#f5f5f4");
  await context.close();
});
