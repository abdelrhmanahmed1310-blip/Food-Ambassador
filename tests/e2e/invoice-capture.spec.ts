import { expect, test } from "@playwright/test";
import { newClient, signUp, uniqueEmail } from "./helpers";

test("invoice from a photo: offered once the assistant is on (ADR-273)", async ({ browser }) => {
  test.setTimeout(60_000);
  const { context, page } = await newClient(browser);
  const slug = await signUp(page, {
    name: "Photo Reader",
    email: uniqueEmail("capture"),
    organization: "Photo Foods",
  });
  await page.goto(`/o/${slug}/purchasing/invoices/new`);
  await expect(page.getByRole("heading", { name: "Read from a photo" })).toBeVisible();
  await expect(
    page.getByText(/To read invoices from photos, an administrator switches on the assistant/),
  ).toBeVisible();
  await expect(page.getByLabel("Photo or PDF of the invoice")).toHaveCount(0);
  // Entering by hand is unchanged.
  await expect(page.getByRole("heading", { name: "Enter by hand" })).toBeVisible();
  await expect(page.getByLabel("Supplier invoice no.")).toBeVisible();
  await context.close();
});
