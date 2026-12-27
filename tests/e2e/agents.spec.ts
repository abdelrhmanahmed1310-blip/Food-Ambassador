import { expect, test } from "@playwright/test";
import { newClient, signUp, uniqueEmail } from "./helpers";

test("agents: switch on, run now, see the run and the inbox (ADR-140)", async ({ browser }) => {
  test.setTimeout(120_000);
  const { context, page } = await newClient(browser);
  const slug = await signUp(page, {
    name: "Owner",
    email: uniqueEmail("agents"),
    organization: "Agent Foods",
  });
  await page.goto(`/o/${slug}`);
  const nav = page.getByRole("navigation", { name: "Main" });
  await nav.getByRole("link", { name: "Agents", exact: true }).click();
  // ADR-180: the overview is the Agents front door.
  await expect(page.getByRole("heading", { name: "Agents overview" })).toBeVisible();
  await expect(page.getByTestId("agents-tiles")).toContainText("Waiting for you");
  await expect(page.getByTestId("agents-overview")).toContainText("Menu & margin agent");
  // ADR-244: an empty organization's agents need setup, linked to the setup check.
  await expect(page.getByTestId("setup-badge-DAILY_CLOSE")).toContainText("Needs setup");
  // ADR-200: each agent's share of the month's limits, for settings managers.
  await expect(page.getByTestId("share-MENU_MARGIN")).toContainText("AI tokens:");
  await expect(page.getByTestId("share-MENU_MARGIN")).toContainText("Actions done alone:");
  await page.getByTestId("process-tabs").getByRole("link", { name: "Inbox" }).click();
  await expect(page.getByRole("heading", { name: "Agent inbox" })).toBeVisible();
  await expect(page.getByText("Nothing here.")).toBeVisible();

  // Settings: both agents, off, draft-only at most.
  await page.getByTestId("process-tabs").getByRole("link", { name: "Agents", exact: true }).click();
  await expect(
    page.getByText(/nothing takes effect until a person approves it, unless you let an agent act/),
  ).toBeVisible();
  // ADR-142, ADR-145, ADR-187: labour vs sales only proposes; invoice matching, food safety and menu & margin may act within limits.
  for (const [kind, options] of [
    ["LABOUR_SALES", 1],
    ["INVOICE_MATCHING", 2],
    ["FOOD_SAFETY", 2],
    ["MENU_MARGIN", 2],
  ] as const) {
    const card = page.getByTestId(`agent-${kind}`);
    await expect(card).toContainText("Off");
    await expect(card.getByLabel("How far it may go").locator("option")).toHaveCount(options);
  }
  // The kill switch pauses every agent action and resumes them.
  const actions = page.getByTestId("agent-actions");
  page.once("dialog", (d) => d.accept());
  await actions.getByRole("button", { name: "Pause all agent actions" }).click();
  await expect(actions).toContainText("All agent actions are paused");
  await actions.getByRole("button", { name: "Resume agent actions" }).click();
  await expect(actions).toContainText("carry out actions after their hold");
  await expect(page.getByRole("heading", { name: "Menu & margin agent" })).toBeVisible();
  const daily = page.getByTestId("agent-DAILY_CLOSE");
  await expect(daily).toContainText("Off");
  await daily.getByLabel("Switched on (runs every day)").check();
  await daily.getByRole("button", { name: "Save" }).click();
  // ADR-244: switched on without a till, the save says what it still needs.
  await expect(daily.getByTestId("needs-setup-DAILY_CLOSE")).toContainText("Tills (registers)");
  await expect(
    daily.getByText("Saved and switched on, but it still needs: Tills (registers)."),
  ).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("agent-DAILY_CLOSE")).toContainText("Runs as Owner");

  // Run it now: it checks yesterday and records the run.
  await page.getByTestId("agent-DAILY_CLOSE").getByRole("button", { name: "Run now" }).click();
  await expect(page.getByText("Run finished. See Runs for the result.")).toBeVisible();
  await page.getByTestId("agent-REPLENISHMENT").getByRole("button", { name: "Run now" }).click();
  await expect(page.getByText("Run finished. See Runs for the result.").last()).toBeVisible();

  await page.getByTestId("process-tabs").getByRole("link", { name: "Runs" }).click();
  await expect(page.getByTestId("agent-run")).toHaveCount(2);
  await page
    .getByTestId("agent-run")
    .filter({ hasText: "Daily close agent" })
    .getByRole("link")
    .click();
  await expect(page.getByText("Done").first()).toBeVisible();
  await expect(page.getByText("Day checked")).toBeVisible();
  await expect(page.getByText(/service calls/)).toBeVisible();
  // ADR-141: no explanation while the AI assistant is off; asking says so.
  await expect(page.getByRole("heading", { name: "What this run means" })).toBeVisible();
  await expect(page.getByText(/No explanation yet/)).toBeVisible();
  // ADR-260: the first run has nothing to compare with.
  await expect(page.getByRole("heading", { name: "Since the previous run" })).toBeVisible();
  await expect(page.getByText(/first successful run here/)).toBeVisible();
  await page.getByRole("button", { name: "Explain this run" }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "The assistant is not switched on." }),
  ).toBeVisible();
  // ADR-150: performance per agent, from the records — under Value Realization (ADR-316).
  await nav.locator("summary", { hasText: /^Value Realization$/ }).click();
  await nav.getByRole("link", { name: "Value delivered" }).click();
  await expect(page.getByRole("heading", { name: "Agent performance" })).toBeVisible();
  await expect(page.getByTestId("performance-DAILY_CLOSE")).toContainText(
    "Too few decisions to say",
  );
  // ADR-261: a monthly target, and this month's progress towards it.
  const targetsForm = page.getByTestId("value-targets-form");
  await targetsForm.getByText("Set monthly targets").click();
  await targetsForm.getByLabel("Invoice matching agent").fill("500");
  await targetsForm.getByRole("button", { name: "Save" }).click();
  await expect(page.getByTestId("value-target-INVOICE_MATCHING")).toContainText("(0%)");
  // ADR-151: what each agent may do, from its record; report-only agents have no step.
  await expect(page.getByTestId("trust-MENU_MARGIN")).toContainText(
    "Switch the agent on in its settings first.",
  );
  await expect(page.getByTestId("trust-LABOUR_SALES")).toHaveCount(0);
  // ADR-265: how the agents' setup changed, field by field.
  // Back to the agents' own tabs.
  await nav.getByRole("link", { name: "Agents", exact: true }).click();
  await page.getByTestId("process-tabs").getByRole("link", { name: "Changes" }).click();
  await expect(page.getByRole("heading", { name: "Agent changes" })).toBeVisible();
  await expect(
    page.locator('[data-testid="change"][data-action="value_targets_set"]'),
  ).toContainText("Value targets set");
  const saved = page
    .locator('[data-testid="change"][data-action="updated"]')
    .filter({ hasText: "Daily close agent" })
    .first();
  await expect(saved).toContainText("enabled: No → Yes");
  // ADR-158: a week of agent work, per agent (last full week by default).
  await page.getByTestId("process-tabs").getByRole("link", { name: "Weekly" }).click();
  await expect(page.getByRole("heading", { name: "Agent week" })).toBeVisible();
  await expect(page.getByTestId("week-DAILY_CLOSE")).toBeVisible();
  // ADR-195: what needs the person now, as in the weekly summary.
  await expect(page.getByTestId("week-now")).toContainText("Waiting for you: 0");
  // ADR-188: the activity timeline shows the two runs and the settings changes.
  await page.getByTestId("process-tabs").getByRole("link", { name: "Activity" }).click();
  await expect(page.getByRole("heading", { name: "Agent activity" })).toBeVisible();
  await expect(page.locator('[data-testid="activity-event"][data-type="RUN"]')).toHaveCount(2);
  await expect(
    page.locator('[data-testid="activity-event"][data-type="SETTINGS_CHANGED"]').first(),
  ).toBeVisible();
  await page.getByTestId("activity-filter").getByLabel("Event").selectOption("RUN");
  await page.getByTestId("activity-filter").getByRole("button", { name: "Apply" }).click();
  await expect(page).toHaveURL(/type=RUN/);
  await expect(page.getByTestId("activity-event")).toHaveCount(2);
  // ADR-189: asking the agents needs the assistant, which is off here.
  await page.getByTestId("process-tabs").getByRole("link", { name: "Ask" }).click();
  await expect(page.getByRole("heading", { name: "Ask your agents" })).toBeVisible();
  await expect(page.getByText("The assistant is not switched on.")).toBeVisible();
  // ADR-185: a preview with the saved settings, nothing saved.
  await page.goto(`/o/${slug}/agents/preview/MENU_MARGIN`);
  await expect(page.getByRole("heading", { name: "Preview: Menu & margin agent" })).toBeVisible();
  await expect(page.getByText("Nothing to propose.")).toBeVisible();
  // ADR-266: undo the daily close save from Changes; it is saved as a new change.
  await page.goto(`/o/${slug}/agents/changes?agent=DAILY_CLOSE`);
  page.once("dialog", (d) => d.accept());
  await page
    .locator('[data-testid="change"][data-action="updated"]')
    .first()
    .getByRole("button", { name: "Undo" })
    .click();
  await expect(page.getByText("Undo of an earlier change")).toBeVisible();
  await context.close();
});
