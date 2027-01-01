import { expect, test, type Browser, type Page } from "@playwright/test";
import { PASSWORD, newClient, signUp, uniqueEmail } from "./helpers";

async function invite(owner: Page, browser: Browser, slug: string, name: string, role: string) {
  await owner.goto(`/o/${slug}/settings/members`);
  await owner.getByLabel("Email").fill(uniqueEmail(name.toLowerCase().replace(/\s+/g, "-")));
  await owner.getByLabel("Role").selectOption({ label: role });
  await owner.getByRole("button", { name: "Invite member" }).click();
  const link = await owner.getByLabel("Invitation link").inputValue();
  const client = await newClient(browser);
  await client.page.goto(new URL(link).pathname);
  await client.page.getByRole("link", { name: "Create an account" }).click();
  await client.page.getByLabel("Full name").fill(name);
  await client.page.getByLabel("Password").fill(PASSWORD);
  await client.page.getByRole("button", { name: "Create account" }).click();
  await expect(client.page).toHaveURL(new RegExp(`/o/${slug}$`));
  return client;
}

test("a recommendation is approved by someone else, done through a task, then checked (ADR-323)", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const { context, page } = await newClient(browser);
  const slug = await signUp(page, {
    name: "Owner",
    email: uniqueEmail("recs"),
    organization: "Rec Foods",
  });
  const admin = await invite(page, browser, slug, "Ada Admin", "Administrator");

  // The owner writes it, with the administrator responsible.
  await page.goto(`/o/${slug}/recommendations`);
  await page.getByLabel("Issue").fill("Food cost rose");
  await page
    .getByLabel("Evidence", { exact: true })
    .fill("Food cost 34% in November against 30% in October");
  await page.getByLabel("Business impact").fill("About 4 points of margin");
  await page.getByLabel("Risk").selectOption("HIGH");
  await page.getByLabel("Recommended action").fill("Re-cost the top ten dishes");
  await page.getByLabel("Responsible person").selectOption({ label: "Ada Admin" });
  await page.getByLabel("Success measure (KPI)").fill("Food cost below 31% for two months");
  await page.getByRole("button", { name: "Create recommendation" }).click();
  await expect(page.getByTestId("recommendation-stage")).toHaveText("Waiting for approval");
  await expect(page.getByText("Waiting for someone other than its author")).toBeVisible();
  const url = page.url();

  // The administrator approves it from their inbox and adds a task for themselves.
  const a = admin.page;
  await a.goto(`/o/${slug}/tasks`);
  await a
    .getByTestId("inbox-toDecide")
    .getByRole("link", { name: /Food cost rose/ })
    .click();
  await a.getByLabel("Decision").selectOption("APPROVED");
  await a.getByLabel("Reason").fill("Worth doing");
  await a.getByRole("button", { name: "Record decision" }).click();
  await expect(a.getByTestId("recommendation-stage")).toHaveText("In progress");
  await a.getByLabel("Task", { exact: true }).fill("Re-cost burgers");
  await a.getByLabel("Owner", { exact: true }).selectOption({ label: "Ada Admin" });
  await a.getByRole("button", { name: "Add task" }).click();
  await expect(a.getByTestId("recommendation-tasks")).toContainText("Re-cost burgers");
  await a.getByTestId("recommendation-tasks").getByRole("button", { name: "Mark done" }).click();
  await expect(a.getByTestId("recommendation-tasks")).toContainText("Done");
  await a.getByRole("button", { name: "Mark implementation done" }).click();
  await expect(a.getByTestId("recommendation-stage")).toHaveText(
    "Done — effectiveness not yet checked",
  );
  // Not the responsible person's to check.
  await expect(a.getByRole("button", { name: "Record result" })).toHaveCount(0);

  // The owner checks it against the success measure.
  await page.goto(url);
  await page.getByLabel("Effectiveness").selectOption("EFFECTIVE");
  await page.getByLabel("Measured result").fill("30.5%");
  await page.getByLabel("What the records show").fill("Food cost 30.5% in December");
  await page.getByRole("button", { name: "Record result" }).click();
  await expect(page.getByTestId("recommendation-stage")).toHaveText("Effective");
  await admin.context.close();
  await context.close();
});
