import { expect, test } from "@playwright/test";
import { newClient, signUp, uniqueEmail } from "./helpers";

test("lab samples: plan, send, results as reported; out of spec opens a non-conformance (ADR-309)", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { context, page } = await newClient(browser);
  const slug = await signUp(page, {
    name: "Owner",
    email: uniqueEmail("lab"),
    organization: "Lab Foods",
  });
  await page.goto(`/o/${slug}/branches/new`);
  await page.getByLabel("Code", { exact: true }).fill("CAI-01");
  await page.getByLabel("Name", { exact: true }).fill("Cairo");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("heading", { name: "Cairo" })).toBeVisible();

  await page.goto(`/o/${slug}/food-safety/records`);
  await page.getByTestId("process-tabs").getByRole("link", { name: "Lab samples" }).click();
  await expect(page.getByRole("heading", { name: "Lab samples" })).toBeVisible();
  await page.getByLabel("Branch").selectOption({ label: "CAI-01 — Cairo" });
  await page.getByLabel("Sample", { exact: true }).selectOption("SURFACE_SWAB");
  await page.getByLabel("What and where").fill("Slicer blade after cleaning");
  await page.getByLabel("Laboratory").fill("City Lab");
  await page.getByRole("button", { name: "Plan sample" }).click();
  await expect(
    page.getByRole("heading", { name: /^LAB-\d{4}-\d{6} — Surface swab$/ }),
  ).toBeVisible();

  await page.getByLabel("Lab reference").fill("CL-991");
  await page.getByRole("button", { name: "Mark as sent" }).click();
  await expect(page.getByText("At the lab")).toBeVisible();

  await page.getByLabel("Test, row 1").fill("Total viable count");
  await page.getByLabel("Result as printed, row 1").fill("240");
  await page.getByLabel("Number, row 1").fill("240");
  await page.getByLabel("Upper limit, row 1").fill("100");
  await page.getByLabel("Test, row 2").fill("Listeria spp.");
  await page.getByLabel("Result as printed, row 2").fill("Not detected");
  await page.getByLabel("Laboratory's verdict, row 2").selectOption("PASS");
  await page.getByRole("button", { name: "Save results" }).click();

  const results = page.getByTestId("lab-results");
  await expect(results).toContainText("Out of spec");
  await expect(results).toContainText("Against your limits");
  await expect(results).toContainText("As the lab states");
  await page.getByRole("link", { name: /^NC-/ }).click();
  await expect(
    page.getByRole("heading", { name: /Lab LAB-.* out of specification/ }),
  ).toBeVisible();
  await context.close();
});
