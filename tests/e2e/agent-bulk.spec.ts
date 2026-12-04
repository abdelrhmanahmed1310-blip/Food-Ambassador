import { expect, test } from "@playwright/test";
import { newClient, signUp, uniqueEmail } from "./helpers";

test("agent proposals: several of one kind decided together, and one snoozed (ADR-219, ADR-221)", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { context, page } = await newClient(browser);
  const slug = await signUp(page, {
    name: "Owner",
    email: uniqueEmail("agent-bulk"),
    organization: "Bulk Foods",
  });

  // A run to hang the proposals on: the daily close, run now from settings.
  await page.goto(`/o/${slug}/agents`);
  await page.getByTestId("agent-DAILY_CLOSE").getByRole("button", { name: "Run now" }).click();
  await expect(page.getByText("Run finished. See Runs for the result.")).toBeVisible();
  await page.goto(`/o/${slug}/agents/runs`);
  await page.getByTestId("agent-run").first().getByRole("link").click();
  await expect(page).toHaveURL(/\/agents\/runs\/[0-9a-f-]{36}$/);
  const runId = page.url().split("/").at(-1)!;

  // Three follow-ups from an outside agent.
  await page.goto(`/o/${slug}/settings/api`);
  await page.getByLabel("Name").fill("Ops agent");
  await page.getByLabel(/MCP: read reports/).check();
  await page.getByLabel(/MCP: approve or reject/).check();
  await page.getByRole("button", { name: "Create key" }).click();
  const shown = page.getByTestId("api-key-once").locator("input");
  await expect(shown).toHaveValue(/^fa_/);
  const key = await shown.inputValue();
  for (const title of ["Check till one", "Check till two", "Check till three"]) {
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
          arguments: { runId, kind: "CHECK", title, body: "Count the drawer.", source: "Ops" },
        },
      },
    });
    expect((await res.json()).result.isError).toBeFalsy();
  }

  // Filter the inbox by kind (ADR-222): none are reorders, all three are follow-ups.
  await page.goto(`/o/${slug}/agents/inbox`);
  const filter = page.getByTestId("inbox-filter");
  await filter.getByLabel("Kind").selectOption("REORDER");
  await filter.getByRole("button", { name: "Apply" }).click();
  await expect(page).toHaveURL(/kind=REORDER/);
  await expect(page.getByTestId("proposal")).toHaveCount(0);
  await filter.getByLabel("Kind").selectOption("FOLLOW_UP");
  await filter.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByTestId("proposal")).toHaveCount(3);

  // Save the filter as a view, then open it from a clean inbox (ADR-227).
  const views = page.getByTestId("inbox-views");
  await views.getByLabel("Save these filters as").fill("Follow-ups");
  await views.getByRole("button", { name: "Save view" }).click();
  await expect(page.getByText("View saved.")).toBeVisible();
  await page.goto(`/o/${slug}/agents/inbox`);
  await page.getByTestId("inbox-view").getByRole("link", { name: "Follow-ups" }).click();
  await expect(page).toHaveURL(/kind=FOLLOW_UP/);
  await expect(page.getByTestId("proposal")).toHaveCount(3);

  // Tick two and reject them together; the filter is kept.
  const bulk = page.locator("form").filter({ has: page.getByTestId("bulk-kind") });
  await expect(bulk).toHaveCount(1);
  for (const title of ["Check till one", "Check till two"])
    await page.getByLabel(`Select ${title}`).check();
  await bulk.getByLabel("Decision").selectOption("REJECT");
  await bulk.getByLabel("Why").selectOption("ALREADY_DONE");
  await bulk.getByRole("button", { name: "Decide selected" }).click();
  await expect(page.getByTestId("bulk-outcome")).toHaveText("2 proposals rejected.");
  await expect(page).toHaveURL(/kind=FOLLOW_UP/);

  // One is left open; the two are with the rejected ones.
  await expect(page.getByTestId("proposal")).toHaveCount(1);
  await expect(page.getByTestId("proposal")).toContainText("Check till three");
  await page.goto(`/o/${slug}/agents/inbox?status=REJECTED`);
  await expect(page.getByTestId("proposal")).toHaveCount(2);

  // Snooze the last one for a day (ADR-221): it leaves Waiting at once, until then or woken.
  await page.goto(`/o/${slug}/agents/inbox`);
  const last = page.getByTestId("proposal").filter({ hasText: "Check till three" });
  await last.getByLabel("Snooze for").selectOption("1");
  await last.getByRole("button", { name: "Snooze" }).click();
  await expect(page.getByTestId("proposal")).toHaveCount(0);
  await page.getByRole("link", { name: "1 snoozed proposal" }).click();
  const snoozed = page.getByTestId("proposal").filter({ hasText: "Check till three" });
  await expect(snoozed.getByTestId("snoozed-until")).toBeVisible();
  await snoozed.getByRole("button", { name: "Wake now" }).click();
  await expect(page.getByTestId("proposal")).toHaveCount(0);
  await page.getByRole("link", { name: "Back to Waiting" }).click();
  await expect(page.getByTestId("proposal")).toHaveCount(1);
  await context.close();
});
