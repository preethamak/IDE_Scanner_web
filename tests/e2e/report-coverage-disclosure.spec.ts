import { expect, test } from "@playwright/test";

const profile = "/extensions/GitHub.copilot";
for (const width of [390, 1366]) {
  test(`coverage details do not obscure the report action at ${width}px`, async ({ page, request }) => {
    await page.setViewportSize({ width, height: 800 });
    const fixture = await (await request.get("http://127.0.0.1:8766/summary.json")).json();
    const extension = fixture.catalog.find((item: { id: string }) => item.id === "GitHub.copilot");
    const published = fixture.inventory.items.find((item: { extension_id: string; version: string }) => item.extension_id === extension.id && item.version === extension.latest_version);
    await page.route("**/api/public/report-notices?*", route => route.fulfill({ json: { notice: null } }));
    await page.goto(`${profile}/versions/${published.version}/scans/${published.scan_id}`);
    const outcome = page.getByRole("region", { name: "Security outcome" });
    const coverage = outcome.getByRole("button", { name: /Executable files/ });
    const action = outcome.getByRole("link");
    await expect(coverage).toHaveAttribute("aria-expanded", "false");
    const id = (await coverage.getAttribute("aria-controls"))!;
    const details = page.locator(`[id=${JSON.stringify(id)}]`);
    await expect(details).toBeHidden();
    // Keyboard access reveals real evidence, not an overlay. Escape closes it.
    await coverage.focus();
    await page.keyboard.press("Space");
    await expect(coverage).toHaveAttribute("aria-expanded", "true");
    await expect(details).toContainText("Completed analyzers:");
    await page.keyboard.press("Escape");
    await expect(details).toBeHidden();
    await coverage.click();
    await expect(details).toBeVisible();
    const panel = (await details.boundingBox())!;
    const cta = (await action.boundingBox())!;
    expect(panel.y + panel.height).toBeLessThanOrEqual(cta.y);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    const target = (await action.getAttribute("href"))!;
    await action.click();
    await expect.poll(() => new URL(page.url()).hash).toBe(target);
  });
}
