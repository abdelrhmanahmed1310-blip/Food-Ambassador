import { expect, test } from "@playwright/test";
import { newClient, signUp, uniqueEmail } from "./helpers";

test("supplier corrective action request: raise, record the answer, verified by someone else (ADR-308)", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { context, page } = await newClient(browser);
  const slug = await signUp(page, {
    name: "Owner",
    email: uniqueEmail("scar"),
    organization: "Scar Foods",
  });
  await page.goto(`/o/${slug}/suppliers/new`);
  await page.getByLabel("Code", { exact: true }).fill("green-farm");
  await page.getByLabel("Name", { exact: true }).fill("Green Farm");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("heading", { name: "Green Farm" })).toBeVisible();

  const section = page.getByTestId("supplier-quality");
  await expect(section).toContainText("No corrective action request.");
  await section.getByLabel("Raised from").selectOption("RECEIVING");
  await section.getByLabel("Title").fill("Warm chicken delivery");
  await section.getByLabel("What was wrong").fill("Delivered at 9 °C on two days");
  await section.getByRole("button", { name: "Raise request" }).click();
  await expect(
    page.getByRole("heading", { name: /^SCAR-\d{4}-\d{6} — Warm chicken delivery$/ }),
  ).toBeVisible();
  await expect(page.getByText("Waiting for the supplier")).toBeVisible();

  await page.getByLabel("Root cause").fill("Van fridge unit failing");
  await page.getByLabel("Corrective action", { exact: true }).fill("Unit replaced");
  await page.getByRole("button", { name: "Record the answer" }).click();
  await expect(page.getByTestId("scar-response")).toContainText("Van fridge unit failing");
  await expect(page.getByText("Answer to verify")).toBeVisible();
  // The person who recorded the answer cannot verify it.
  await expect(
    page.getByText("Someone other than the person who recorded the answer must verify it."),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Verify and close" })).toHaveCount(0);

  await page.goto(`/o/${slug}/suppliers/corrective-requests`);
  await expect(page.getByTestId("scars")).toContainText("Warm chicken delivery");
  await context.close();
});
