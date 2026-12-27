import { expect, test } from "@playwright/test";
import { newClient, signUp, uniqueEmail } from "./helpers";

test("business profile: two answers give recommendations and a roadmap; modules not needed can be hidden (ADR-315)", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { context, page } = await newClient(browser);
  const slug = await signUp(page, {
    name: "Owner",
    email: uniqueEmail("profile"),
    organization: "Profile Foods",
  });
  await page.goto(`/o/${slug}`);
  await page
    .getByTestId("onboarding-prompt")
    .getByRole("link", { name: "Start the business profile" })
    .click();

  await page.getByLabel("Industry").selectOption("DISTRIBUTOR");
  await page.getByLabel("Saudi Arabia").check();
  await page.getByLabel("Employees").selectOption("1_10");
  await page.getByLabel("Waste", { exact: true }).check();
  await page.getByRole("button", { name: "Save and see recommendations" }).click();
  await expect(page.getByText("Saved. Your recommendations are below.")).toBeVisible();

  await expect(page.getByTestId("roadmap")).toContainText("Add your branches or sites");
  await expect(page.getByTestId("roadmap")).not.toContainText("Load the menu");
  await expect(page.getByTestId("agent-recommendations")).toContainText("Waste & expiry agent");

  await page.getByLabel("Also hide the modules not recommended").check();
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByText(/Done: 0 switched on, \d+ hidden\./)).toBeVisible();
  await expect(page.getByTestId("module-recommendations")).toContainText("Hidden");

  // Done: the overview no longer asks.
  await page.goto(`/o/${slug}`);
  await expect(page.getByTestId("onboarding-prompt")).toHaveCount(0);
  await context.close();
});
