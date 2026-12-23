import { expect, test } from "@playwright/test";
import { newClient, signUp, uniqueEmail } from "./helpers";

test("AI drafts: offered only with the assistant switched on, never simulated (ADR-304)", async ({
  browser,
}) => {
  const { context, page } = await newClient(browser);
  const slug = await signUp(page, {
    name: "Owner",
    email: uniqueEmail("ai-drafts"),
    organization: "Draft Foods",
  });
  for (const path of ["documents/new", "haccp/new"]) {
    await page.goto(`/o/${slug}/food-safety/${path}`);
    await expect(
      page.getByText("Switch on the assistant in Settings to draft with AI."),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: /^Draft the/ })).toHaveCount(0);
  }
  await context.close();
});
