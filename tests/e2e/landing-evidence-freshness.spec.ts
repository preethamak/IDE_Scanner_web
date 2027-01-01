import { expect, test } from "@playwright/test";

test("landing distinguishes published preview evidence from a registry snapshot", async ({ browser, baseURL }) => {
  const page = await browser.newPage({ baseURL, javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
  try {
    await page.goto("/");
    const hero = page.getByRole("heading", { level: 1 });
    await expect(hero).toHaveText("Check extensions before you install.");
    await expect(page.getByText("Review evidence for an exact release, and compare analyzed versions.", { exact: false })).toBeVisible();

    const stats = page.getByRole("region", { name: "Registry statistics" });
    await expect(stats.getByText(/Registry snapshot/)).toBeVisible();
    await expect(stats.getByText(/Snapshot date is not scan freshness/)).toBeVisible();
    const scan = stats.locator("time");
    await expect(scan).toHaveCount(1);
    const date = await scan.getAttribute("datetime");
    expect(date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    await expect(scan).toHaveText(date!);
    await expect(stats.getByText(/Preview scan date/)).toBeVisible();
    const status = stats.getByRole("link", { name: /Scan service status/ });
    await expect(status).toHaveAttribute("href", "/status");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  } finally {
    await page.close();
  }
});

test("landing status link opens the public service health page", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  const status = page.getByRole("region", { name: "Registry statistics" }).getByRole("link", { name: /Scan service status/ });
  await status.click();
  await expect(page).toHaveURL(/\/status$/);
  await expect(page.getByRole("heading", { name: "GuardRails service status" })).toBeVisible({ timeout: 20_000 });
});
