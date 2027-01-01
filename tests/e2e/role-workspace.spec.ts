import { expect, test } from "@playwright/test";
import { newClient, signUp, uniqueEmail } from "./helpers";

test("role workspace: conversation, schedule, documents and knowledge in one place (ADR-326)", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { context, page } = await newClient(browser);
  const slug = await signUp(page, {
    name: "Owner",
    email: uniqueEmail("ws"),
    organization: "Workspace Foods",
  });
  await page.goto(`/o/${slug}/agents/roles/QUALITY`);
  const nav = page.getByRole("navigation", { name: "Workspace sections" });
  for (const s of ["Conversation", "Tasks", "Schedule", "Documents", "Knowledge (notes)"])
    await expect(nav.getByRole("link", { name: s })).toBeVisible();
  await expect(page.getByTestId("role-schedule")).toContainText("Nothing falls due.");

  // A document for the role.
  await page
    .locator("#documents")
    .locator('input[type="file"]')
    .setInputFiles({
      name: "audit-plan.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("%PDF-1.4\n% plan\n%%EOF\n"),
    });
  await page.locator("#documents").getByRole("button", { name: "Attach file" }).click();
  await expect(page.locator("#documents").getByTestId("attachments")).toContainText(
    "audit-plan.pdf",
  );

  // Ask the role: the answer comes from its records, through the Hub.
  await page.locator("#conversation").getByLabel("Question").fill("Are audits on track?");
  await page.getByRole("button", { name: "Ask this role" }).click();
  await expect(page.getByText("Asked of one role")).toBeVisible();
  await expect(page.getByTestId("hub-steps")).toContainText("Quality Manager");
  await page.goto(`/o/${slug}/agents/roles/QUALITY`);
  await expect(page.getByTestId("role-conversation")).toContainText("Are audits on track?");
  await context.close();
});
