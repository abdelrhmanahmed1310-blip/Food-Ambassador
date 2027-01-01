import { expect, test } from "@playwright/test";
import { newClient, signUp, uniqueEmail } from "./helpers";

test("agent roles: 18 department roles over the agents, with settings and notes (ADR-324)", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { context, page } = await newClient(browser);
  const slug = await signUp(page, {
    name: "Owner",
    email: uniqueEmail("roles"),
    organization: "Role Foods",
  });
  await page.goto(`/o/${slug}/agents/overview`);
  await page.getByRole("link", { name: "Roles", exact: true }).first().click();
  await expect(page.getByRole("heading", { name: "Agent roles" })).toBeVisible();
  const cards = page.getByTestId("agent-roles");
  await expect(cards.getByRole("link", { name: "Open role" })).toHaveCount(18);
  await expect(cards).toContainText("Food Cost Controller");
  await expect(cards).toContainText("Analysis and drafting only");

  await page.goto(`/o/${slug}/agents/roles/FOOD_COST`);
  await expect(page.getByTestId("role-agents")).toContainText("Approval rule:");
  await expect(
    page.getByTestId("role-areas").getByRole("link", { name: "Food cost" }),
  ).toBeVisible();

  await page.getByLabel("Name", { exact: true }).fill("Cost Lead");
  await page.getByLabel("Accountable person").selectOption({ label: "Owner" });
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("heading", { name: "Cost Lead" })).toBeVisible();
  await expect(page.getByText("Accountable: Owner")).toBeVisible();

  await page.getByLabel("Note", { exact: true }).fill("Dairy contract renews in March");
  await page.getByRole("button", { name: "Add note" }).click();
  await expect(page.getByTestId("role-notes")).toContainText("Dairy contract renews in March");
  await expect(page.getByTestId("role-notes")).toContainText("Provided by a person");
  await context.close();
});
