import { expect, test } from "@playwright/test";
import { newClient, signUp, uniqueEmail } from "./helpers";

test("assistant in context: the header link carries the page into the assistant (ADR-306)", async ({
  browser,
}) => {
  const { context, page } = await newClient(browser);
  const slug = await signUp(page, {
    name: "Owner",
    email: uniqueEmail("ask-here"),
    organization: "Context Foods",
  });
  await page.goto(`/o/${slug}/food-safety/non-conformances`);
  const ask = page.getByTestId("ask-here");
  await expect(ask).toHaveAttribute(
    "href",
    `/o/${slug}/assistant?from=food-safety%2Fnon-conformances`,
  );
  await expect(ask).toHaveAccessibleName("Ask the assistant about this page");
  await ask.click();
  await expect(page).toHaveURL(new RegExp(`/o/${slug}/assistant\\?from=`));
  // Not switched on in a new organization: it says so; nothing is answered.
  await expect(page.getByText("The assistant is not switched on.")).toBeVisible();
  await expect(page.getByTestId("ask-here")).toHaveCount(0);
  await context.close();
});
