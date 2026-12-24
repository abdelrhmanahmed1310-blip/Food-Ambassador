import { expect, test } from "@playwright/test";
import { newClient, signUp, uniqueEmail } from "./helpers";

test("supplier document intake: offered only with the assistant on; lab reports are a document type (ADR-305)", async ({
  browser,
}) => {
  const { context, page } = await newClient(browser);
  const slug = await signUp(page, {
    name: "Owner",
    email: uniqueEmail("intake"),
    organization: "Intake Foods",
  });
  await page.goto(`/o/${slug}/suppliers/new`);
  await page.getByLabel("Code", { exact: true }).fill("green-farm");
  await page.getByLabel("Name", { exact: true }).fill("Green Farm");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("heading", { name: "Green Farm" })).toBeVisible();

  const intake = page.getByTestId("intake");
  await expect(intake).toContainText("Read from a photo or PDF");
  await expect(intake).toContainText("Switch on the assistant in Settings");
  await expect(intake.getByRole("button", { name: "Read the document" })).toHaveCount(0);
  // A lab report can be kept as a supplier document by hand too.
  await expect(
    page
      .locator('select[name="type"] option[value="LAB_REPORT"]', { hasText: "Lab report" })
      .first(),
  ).toBeAttached();
  await context.close();
});
