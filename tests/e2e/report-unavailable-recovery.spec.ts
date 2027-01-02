import { expect, test } from "@playwright/test";

const summary = "/extensions/e2e.report-unavailable/versions/1.0.0";
const report = `${summary}/scans/e2e-invalid-report`;

test("an invalid exact report offers a mobile return to its historical release summary", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("http://127.0.0.1:8765/**", route => route.continue({
    headers: { ...route.request().headers(), authorization: "Bearer fixture-report-reader" },
  }));
  await page.goto(summary);
  const link = page.getByRole("link", { name: /Open Full Analysis/i });
  await expect(link).toHaveAttribute("href", report);
  await link.click();
  await expect(page).toHaveURL(url => url.pathname === report);
  await expect(page.getByRole("heading", { name: "This immutable report cannot be verified." })).toBeVisible();
  await expect(page.getByText(/Do not use this report as approval/)).toBeVisible();
  await expect(page.getByText("Invalid report evidence sentinel")).toHaveCount(0);
  await expect(page.getByText("unsupported-fixture-decision")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const recovery = page.getByRole("link", { name: "Return to release summary" });
  await expect(recovery).toHaveAttribute("href", summary);
  await recovery.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(url => url.pathname === summary);
  await expect(page.getByText("Extension Security Summary", { exact: true })).toBeVisible();
});
