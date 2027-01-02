import { expect, test } from "@playwright/test";

test("mobile extension profile discloses the recorded evidence time before the report", async ({ page, request }) => {
  const fixture = await request.get("http://127.0.0.1:8766/summary.json");
  const data = await fixture.json();
  const extension = data.catalog.find((item: { id: string }) => item.id === "GitHub.copilot");
  const published = data.inventory.items.find((item: { extension_id: string; version: string }) =>
    item.extension_id === extension.id && item.version === extension.latest_version);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/extensions/GitHub.copilot");
  const overview = page.locator("#overview");
  const evidence = overview.getByText(/Analysis recorded|Analysis date unavailable/);
  await expect(evidence).toContainText("Analysis recorded");
  await expect(evidence.locator("time")).toHaveAttribute("datetime", new Date(published.scanned_at).toISOString());
  await expect(evidence).toContainText("UTC");
  await expect(evidence).toContainText("not a live safety guarantee");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const report = overview.getByRole("link", { name: "Read Analysis Report" });
  await expect(report).toHaveAttribute("href", `/extensions/${extension.id}/versions/${published.version}`);
  await report.click();
  await expect(page.getByText("Extension Security Summary", { exact: true })).toBeVisible();
});

test("unscanned mobile profile does not invent or imply a recorded analysis date", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/extensions/e2e.guest-scan");
  const overview = page.locator("#overview");
  await expect(overview).toContainText("This version has not been scanned yet.");
  await expect(overview.getByText(/Analysis recorded|Analysis date unavailable/)).toHaveCount(0);
  await expect(overview.getByRole("link", { name: "Read Analysis Report" })).toHaveCount(0);
});
