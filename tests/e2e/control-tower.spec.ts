import { expect, test } from "@playwright/test";
import { newClient, signUp, uniqueEmail } from "./helpers";

test("control tower: figures from own records, labelled, no data where nothing is recorded (ADR-300)", async ({
  browser,
}) => {
  const { context, page } = await newClient(browser);
  const slug = await signUp(page, {
    name: "Owner",
    email: uniqueEmail("tower"),
    organization: "Tower Foods",
  });
  await page.goto(`/o/${slug}`);
  await page.getByTestId("process-tabs").getByRole("link", { name: "AI Control Tower" }).click();
  await expect(page.getByRole("heading", { name: "AI Control Tower" })).toBeVisible();
  await expect(page.getByTestId("tower-legend")).toContainText("No demonstration figures");

  // A new organization has recorded nothing: no score is invented.
  const score = page.locator('[data-tile="FOOD_SAFETY_SCORE"]');
  await expect(score).toContainText("No data");
  await expect(score).toContainText("Calculated");
  const critical = page.locator('[data-tile="CRITICAL_NCS"]');
  await expect(critical).toContainText("Actual");
  await expect(critical).toContainText("On track");
  await critical.click();
  await expect(page).toHaveURL(new RegExp(`/o/${slug}/food-safety/non-conformances$`));
  await context.close();
});
