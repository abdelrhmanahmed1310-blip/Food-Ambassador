import { writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { newClient, signUp, uniqueEmail } from "./helpers";

test("branded PDF reports: a non-conformance and the Control Tower download as PDF (ADR-314)", async ({
  browser,
}, testInfo) => {
  test.setTimeout(120_000);
  const { context, page } = await newClient(browser);
  const slug = await signUp(page, {
    name: "Owner",
    email: uniqueEmail("fsreports"),
    organization: "Report Foods",
  });
  await page.goto(`/o/${slug}/branches/new`);
  await page.getByLabel("Code", { exact: true }).fill("CAI-01");
  await page.getByLabel("Name", { exact: true }).fill("Cairo");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("heading", { name: "Cairo" })).toBeVisible();

  await page.goto(`/o/${slug}/food-safety/non-conformances`);
  await page.getByLabel("Branch").selectOption({ label: "CAI-01 — Cairo" });
  await page.getByLabel("Severity").selectOption("HIGH");
  await page.getByLabel("Title").fill("Walk-in at 9 °C");
  await page.getByLabel("Description").fill("Door left open overnight");
  await page.getByRole("button", { name: "Raise" }).click();
  await expect(page.getByTestId("report-pdf")).toBeVisible();

  for (const link of [
    await page.getByTestId("report-pdf").getAttribute("href"),
    `/o/${slug}/control-tower/pdf`,
  ]) {
    const res = await page.request.get(link!);
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"]).toBe("application/pdf");
    const body = await res.body();
    expect(body.subarray(0, 5).toString()).toBe("%PDF-");
    await writeFile(testInfo.outputPath(`${link!.split("/").slice(-2).join("-")}.pdf`), body);
  }
  // In Arabic too: the same report with the Arabic logo and text.
  await context.addCookies([{ name: "fa_locale", value: "ar", url: new URL(page.url()).origin }]);
  const ar = await page.request.get(`/o/${slug}/control-tower/pdf`);
  expect(ar.status()).toBe(200);
  await writeFile(testInfo.outputPath("control-tower-ar.pdf"), await ar.body());
  await context.clearCookies({ name: "fa_locale" });
  await page.goto(`/o/${slug}/control-tower`);
  await expect(page.getByTestId("report-pdf")).toHaveAttribute(
    "href",
    `/o/${slug}/control-tower/pdf`,
  );
  await context.close();
});
