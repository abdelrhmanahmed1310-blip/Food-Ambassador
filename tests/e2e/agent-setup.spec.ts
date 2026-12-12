import { expect, test } from "@playwright/test";
import { newClient, signUp, uniqueEmail } from "./helpers";

test("agents setup check: what each agent still needs, with where to fix it (ADR-243)", async ({
  browser,
}) => {
  const { context, page } = await newClient(browser);
  const slug = await signUp(page, {
    name: "Owner",
    email: uniqueEmail("agent-setup"),
    organization: "Setup Foods",
  });
  await page.goto(`/o/${slug}/agents/overview`);
  await page.getByTestId("process-tabs").getByRole("link", { name: "Setup check" }).click();
  await expect(page.getByRole("heading", { name: "Setup check" })).toBeVisible();
  await expect(page.getByText("0 of 11 are ready.")).toBeVisible();

  const close = page.getByTestId("setup-DAILY_CLOSE");
  await expect(close).toContainText("Needs setup");
  await expect(close).toContainText("Access to do its work");
  await expect(close).toContainText("Add the branch tills it checks at close.");
  await close.getByRole("link", { name: "Open" }).first().click();
  await expect(page).toHaveURL(new RegExp(`/o/${slug}/pos$`));
  await context.close();
});
