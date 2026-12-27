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

test("course material and quiz: written, approved by someone else, passed online records completion (ADR-313)", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const owner = await newClient(browser);
  const page = owner.page;
  const slug = await signUp(page, {
    name: "Trainer",
    email: uniqueEmail("quiz-owner"),
    organization: "Quiz Foods",
  });
  await page.goto(`/o/${slug}/branches/new`);
  await page.getByLabel("Code", { exact: true }).fill("RUH-01");
  await page.getByLabel("Name", { exact: true }).fill("Olaya");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("heading", { name: "Olaya" })).toBeVisible();
  // The trainer is also an employee, so they can take the quiz.
  await page.goto(`/o/${slug}/hr/employees/new`);
  await page.getByLabel("First name").fill("Huda");
  await page.getByLabel("Last name").fill("Saleh");
  await page.getByLabel("Job title").fill("Line cook");
  await page.getByLabel("Hire date").fill("2026-01-10");
  await page.getByLabel("Sign-in account").selectOption({ index: 1 });
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("heading", { name: "Huda Saleh" })).toBeVisible();

  await page.goto(`/o/${slug}/hr/learning/courses`);
  await page.getByLabel("Code").fill("HW");
  await page.getByLabel("Name", { exact: true }).fill("Hand washing");
  await page.getByLabel("Delivery").selectOption("ONLINE");
  await page.getByRole("button", { name: "Add course" }).click();
  await page.getByTestId("course-HW").getByRole("link", { name: "Material and quiz" }).click();

  await page
    .getByLabel("Material")
    .fill("Wash hands with soap for 20 seconds before handling food.");
  await page.getByLabel("Pass mark (%)").fill("100");
  await page.getByRole("button", { name: "Start draft" }).click();
  await expect(page.getByTestId("draft-material")).toBeVisible();
  await page.getByText("Add question", { exact: true }).first().click();
  await page.getByLabel("Question").fill("When do you wash hands?");
  await page.getByLabel("Answer 1").fill("Before handling food");
  await page.getByLabel("Answer 2").fill("Only at the end of the shift");
  await page.getByLabel("Correct answer").selectOption("1");
  await page.getByRole("button", { name: "Add question" }).click();
  await expect(page.getByTestId("draft-material")).toContainText("When do you wash hands?");
  await expect(
    page.getByText("Someone other than whoever wrote or last changed this draft must approve it."),
  ).toBeVisible();
  const materialUrl = new URL(page.url()).pathname;

  const ops = await invite(page, browser, slug, "Ops Lead", "Operations Manager");
  await ops.page.goto(materialUrl);
  await ops.page.getByRole("button", { name: "Approve this version" }).click();
  await expect(ops.page.getByTestId("approved-material")).toContainText("Version 1");

  await page.goto(`/o/${slug}/my/training`);
  await page.getByTestId("my-quizzes").getByRole("link", { name: "HW — Hand washing" }).click();
  await expect(page.getByTestId("material-content")).toContainText("20 seconds");
  await page.getByLabel("Before handling food").check();
  await page.getByRole("button", { name: "Submit answers" }).click();
  await expect(page.getByTestId("quiz-result")).toContainText("Passed: 100.00%");
  await expect(page.getByText("The course is recorded as completed.")).toBeVisible();

  await ops.context.close();
  await owner.context.close();
});
