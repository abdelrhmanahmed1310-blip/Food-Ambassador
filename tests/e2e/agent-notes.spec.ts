import { expect, test } from "@playwright/test";
import { newClient, signUp, uniqueEmail } from "./helpers";

test("agent proposals: a follow-up from an outside agent gets a note in the inbox (ADR-184, ADR-194)", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { context, page } = await newClient(browser);
  const slug = await signUp(page, {
    name: "Owner",
    email: uniqueEmail("agent-notes"),
    organization: "Note Foods",
  });

  // A run to hang the proposal on: the daily close, run now from settings.
  await page.goto(`/o/${slug}/agents`);
  await page.getByTestId("agent-DAILY_CLOSE").getByRole("button", { name: "Run now" }).click();
  await expect(page.getByText("Run finished. See Runs for the result.")).toBeVisible();
  await page.goto(`/o/${slug}/agents/runs`);
  await page.getByTestId("agent-run").first().getByRole("link").click();
  await expect(page).toHaveURL(/\/agents\/runs\/[0-9a-f-]{36}$/);
  const runId = page.url().split("/").at(-1)!;

  // An outside agent with a key that may decide suggests a next step on it.
  await page.goto(`/o/${slug}/settings/api`);
  await page.getByLabel("Name").fill("Ops agent");
  await page.getByLabel(/MCP: read reports/).check();
  await page.getByLabel(/MCP: approve or reject/).check();
  await page.getByRole("button", { name: "Create key" }).click();
  const shown = page.getByTestId("api-key-once").locator("input");
  await expect(shown).toHaveValue(/^fa_/);
  const key = await shown.inputValue();
  const res = await page.context().request.post("/api/mcp", {
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    data: {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "propose_follow_up",
        arguments: {
          runId,
          kind: "CHECK",
          title: "Count the cash drawer at the main till",
          body: "Yesterday's close had no sales recorded; check the till was used.",
          source: "Ops agent",
        },
      },
    },
  });
  expect((await res.json()).result.isError).toBeFalsy();

  // In the inbox, the team leaves a note on it.
  await page.goto(`/o/${slug}/agents/inbox`);
  const card = page
    .getByTestId("proposal")
    .filter({ hasText: "Count the cash drawer at the main till" });
  await expect(card).toBeVisible();
  await card.getByLabel("Note for the team").fill("Checking with the morning shift.");
  await card.getByRole("button", { name: "Add note" }).click();
  await expect(card.getByText("Note added.")).toBeVisible();
  await page.reload();
  const again = page
    .getByTestId("proposal")
    .filter({ hasText: "Count the cash drawer at the main till" });
  await expect(again.getByTestId("comment")).toContainText("Checking with the morning shift.");
  await expect(again.getByTestId("comment")).toContainText("Owner");

  // A quick note, without typing (ADR-198).
  await again.getByLabel("Quick note").selectOption("Done by hand");
  await again.getByRole("button", { name: "Add note" }).click();
  await expect(again.getByText("Note added.")).toBeVisible();
  await page.reload();
  await expect(
    page
      .getByTestId("proposal")
      .filter({ hasText: "Count the cash drawer at the main till" })
      .getByTestId("comment"),
  ).toHaveCount(2);
  await expect(page.getByTestId("comment").last()).toContainText("Done by hand");

  // The note shows in the activity timeline too (ADR-188).
  await page.goto(`/o/${slug}/agents/activity?type=COMMENTED`);
  const notes = page.locator('[data-testid="activity-event"][data-type="COMMENTED"]');
  await expect(notes).toHaveCount(2);
  await expect(notes.filter({ hasText: "Checking with the morning shift." })).toHaveCount(1);
  await expect(notes.filter({ hasText: "Done by hand" })).toHaveCount(1);
  await context.close();
});
