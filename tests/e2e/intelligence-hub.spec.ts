import { expect, test } from "@playwright/test";
import { newClient, signUp, uniqueEmail } from "./helpers";

test("Intelligence Hub: a question goes to the roles that cover it, with findings labelled (ADR-325)", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { context, page } = await newClient(browser);
  const slug = await signUp(page, {
    name: "Owner",
    email: uniqueEmail("hub"),
    organization: "Hub Foods",
  });
  // A note the procurement role should know.
  await page.goto(`/o/${slug}/agents/roles/PROCUREMENT`);
  await page.getByLabel("Note", { exact: true }).fill("Dairy contract renews in March");
  await page.getByRole("button", { name: "Add note" }).click();
  await expect(page.getByTestId("role-notes")).toContainText("Dairy contract renews in March");

  await page.goto(`/o/${slug}/agents/overview`);
  await page.getByRole("link", { name: "Intelligence Hub" }).first().click();
  await page.getByLabel("Question").fill("Why is food cost above target?");
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  await expect(page.getByText("Topic from the question: Food cost")).toBeVisible();
  const steps = page.getByTestId("hub-steps");
  for (const role of [
    "Food Cost Controller",
    "Procurement Manager",
    "Culinary & Menu Consultant",
    "Operations Manager",
  ])
    await expect(steps).toContainText(role);
  await expect(steps).toContainText("Provided by a person");
  // A new organization has nothing open: the Hub says so instead of inventing a plan.
  await expect(page.getByTestId("hub-plan")).toContainText(
    "None of the roles asked found anything in the records",
  );

  await page.goto(`/o/${slug}/agents/hub`);
  await expect(page.getByTestId("hub-history")).toContainText("Why is food cost above target?");
  await context.close();
});
