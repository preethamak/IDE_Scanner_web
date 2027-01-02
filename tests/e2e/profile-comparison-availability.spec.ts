import { expect, test } from "@playwright/test";

test("single published release exposes comparison availability rather than a delta", async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  const fixture = await (await request.get("http://127.0.0.1:8766/summary.json")).json();
  const extension = fixture.catalog.find((item: { id: string }) => item.id === "GitHub.copilot");
  const reports = fixture.inventory.items.filter((item: { extension_id: string }) => item.extension_id === extension.id);
  expect(reports).toHaveLength(1);
  let comparisons = 0;
  await page.route("**/api/extensions/*/compare?*", route => { comparisons++; return route.continue(); });
  await page.goto("/extensions/GitHub.copilot");
  const action = page.getByRole("link", { name: "Check comparison availability" });
  await expect(action).toHaveAccessibleDescription("Two completed release scans are not listed here. Check availability for the versions you want to compare.");
  await expect(action).toHaveAttribute("href", `/compare?extension=GitHub.copilot&to=${extension.latest_version}`);
  const report = page.getByRole("link", { name: "Read Analysis Report" });
  await expect(report).toHaveAttribute("href", `/extensions/GitHub.copilot/versions/${extension.latest_version}`);
  await report.click();
  await expect(page).toHaveURL(url => url.pathname === `/extensions/GitHub.copilot/versions/${extension.latest_version}`);
  await page.goBack();
  await expect(action).toBeVisible();
  await action.click();
  await expect(page.getByRole("heading", { name: "No analyzed baseline listed" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Compare releases", exact: true })).toBeDisabled();
  await expect(page.getByText("Comparison result", { exact: true })).toHaveCount(0);
  expect(comparisons).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test("two distinct completed listings keep the real compare affordance before hydration", async ({ browser, baseURL }) => {
  const page = await browser.newPage({ baseURL, javaScriptEnabled: false });
  try {
    await page.goto("/extensions/e2e.profile-comparison-pair");
    const action = page.getByRole("link", { name: "Compare releases", exact: true });
    await expect(action).toHaveAccessibleDescription("Two completed release scans are listed. Exact evidence is checked before comparison.");
    await expect(action).toHaveAttribute("href", "/compare?extension=e2e.profile-comparison-pair&to=2.0.0");
    await action.click();
    await expect(page).toHaveURL(url => url.pathname === "/compare" && url.searchParams.get("to") === "2.0.0");
  } finally {
    await page.close();
  }
});
