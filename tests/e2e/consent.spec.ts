import { expect, test } from "@playwright/test";
import { newClient, signUp, uniqueEmail } from "./helpers";

test("consent records: a guest's consent history, the register and its export (ADR-318)", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const { context, page } = await newClient(browser);
  const slug = await signUp(page, {
    name: "Owner",
    email: uniqueEmail("consent"),
    organization: "Consent Foods",
  });
  await page.goto(`/o/${slug}/pos/customers`);
  await page.getByLabel("Name").fill("Huda Saleh");
  await page.getByLabel("Phone").fill("0501239876");
  await page.getByLabel("Agrees to receive offers").check();
  await page.getByRole("button", { name: "Add customer" }).click();
  // Adding a guest opens their page.
  await expect(page.getByRole("heading", { name: "Huda Saleh" })).toBeVisible();
  await expect(page.getByTestId("consent-history")).toContainText("Consent given");
  await expect(page.getByTestId("consent-history")).toContainText("Entered by staff");

  await page.goto(`/o/${slug}/settings/privacy`);
  await expect(page.getByTestId("consenting")).toContainText("1 guest consents to offers now.");
  await expect(page.getByTestId("consent-register")).toContainText("Entered by staff");
  const res = await page.request.get((await page.getByTestId("consent-csv").getAttribute("href"))!);
  expect(res.status()).toBe(200);
  const csv = await res.text();
  expect(csv).toContain("MARKETING,yes,STAFF_ENTRY");
  expect(csv).not.toContain("Huda");
  expect(csv).not.toContain("0501239876");
  await context.close();
});
