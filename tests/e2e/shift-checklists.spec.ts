import { expect, test } from "@playwright/test";
import { newClient, signUp, uniqueEmail } from "./helpers";

test("checklists by shift: schedule one, see it due today, start it from the list, done (ADR-303)", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { context, page } = await newClient(browser);
  const slug = await signUp(page, {
    name: "Owner",
    email: uniqueEmail("shift"),
    organization: "Shift Foods",
  });
  await page.goto(`/o/${slug}/branches/new`);
  await page.getByLabel("Code", { exact: true }).fill("CAI-01");
  await page.getByLabel("Name", { exact: true }).fill("Cairo");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("heading", { name: "Cairo" })).toBeVisible();

  await page.goto(`/o/${slug}/food-safety/checklists`);
  await expect(page.getByText("No checklist is scheduled today")).toBeVisible();
  await page.getByLabel("Name").fill("Opening checks");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("heading", { name: "Opening checks" })).toBeVisible();
  await page.getByLabel("Item", { exact: true }).fill("Hand-wash station stocked");
  await page.getByLabel("Answer", { exact: true }).selectOption("YES_NO");
  await page.getByRole("button", { name: "Add item" }).click();
  await expect(page.getByText("Hand-wash station stocked").first()).toBeVisible();

  // Due by the end of the day, every day, for anyone who records food safety.
  await page.goto(`/o/${slug}/food-safety/checklists`);
  await page.getByLabel("Checklist").selectOption({ label: "Opening checks" });
  await page.getByLabel("Branch").selectOption({ label: "CAI-01 — Cairo" });
  await page.getByLabel("Shift").selectOption("OPENING");
  await page.getByLabel("Due by").fill("23:59");
  await page.getByRole("button", { name: "Add schedule" }).click();
  await expect(page.getByText("Schedule added.")).toBeVisible();
  await expect(page.getByTestId("schedules")).toContainText("every day");

  const row = page.getByTestId("today-checklists").locator("tr").first();
  await expect(row).toHaveAttribute("data-status", "DUE");
  await expect(row).toContainText("For you");
  await row.getByRole("link", { name: "Start" }).click();
  await expect(page.getByRole("heading", { name: "Opening checks" })).toBeVisible();
  const run = page
    .locator("form")
    .filter({ has: page.getByRole("button", { name: "Submit checklist" }) });
  await expect(run.getByLabel("Branch")).toHaveValue(/.+/);
  await run.getByLabel("Answer", { exact: true }).selectOption("yes");
  await run.getByRole("button", { name: "Submit checklist" }).click();
  await expect(page.getByText("All passed").first()).toBeVisible();

  await page.goto(`/o/${slug}/food-safety/checklists`);
  await expect(page.getByTestId("today-checklists").locator("tr").first()).toHaveAttribute(
    "data-status",
    "DONE",
  );
  await context.close();
});
