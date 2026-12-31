import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

const extensionId = "fixture.editor";
const marketplaceResult = (registry: "vs-marketplace" | "openvsx", version: string) => ({
  extension_id: extensionId, display_name: "Fixture Editor", publisher: "fixture", registry, version,
  match_reason: "exact_identity", install_count: 10, rating_count: 0, publisher_verified: false,
});

test("registry search identifies exact marketplace choices and announces results for keyboard users", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let requests = 0;
  await page.route("**/api/marketplace/search?*", route => {
    requests += 1;
    const query = new URL(route.request().url()).searchParams.get("q");
    const matches = query === extensionId ? [marketplaceResult("vs-marketplace", "2.0.0"), marketplaceResult("openvsx", "1.9.0")] : [];
    return route.fulfill({ json: { query, exact_match: matches[0] || null, exact_matches: matches,
      matching_extensions: [], related_extensions: [], matching_publishers: [], results: [] } });
  });
  await page.goto("/registry");
  const input = page.getByRole("textbox", { name: "Find an extension" });
  const search = page.locator(".themedSearch");
  const status = search.getByRole("status");
  await expect(status).toHaveText("");
  await input.fill(extensionId);
  await expect(status).toHaveText("");
  expect(requests).toBe(0);
  await input.press("Enter");
  await expect(status).toHaveText("Search complete for fixture.editor. 2 extension results.");
  expect(requests).toBe(1);

  const marketplace = search.getByRole("link", { name: "Open profile: Fixture Editor (fixture.editor), VS Marketplace, listed version 2.0.0", exact: true });
  const openVsx = search.getByRole("link", { name: "Open profile: Fixture Editor (fixture.editor), Open VSX, listed version 1.9.0", exact: true });
  await expect(marketplace).toHaveAttribute("href", "/extensions/fixture.editor");
  await expect(openVsx).toHaveAttribute("href", "/extensions/open-vsx/fixture.editor");
  await expect(input).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(search.getByRole("button", { name: "Find extension", exact: true })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(search.getByRole("combobox", { name: "Marketplace" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(marketplace).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(openVsx).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const accessibility = await new AxeBuilder({ page }).include(".themedSearch").withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(accessibility.violations.filter(violation => violation.impact === "serious" || violation.impact === "critical")).toEqual([]);

  await input.fill("missing.editor");
  await expect(status).toHaveText("Search complete for fixture.editor. 2 extension results.");
  expect(requests).toBe(1);
  await input.press("Enter");
  await expect(status).toHaveText("Search complete for missing.editor. 0 extension results.");
  await expect(search.getByText("No results for")).toBeVisible();
  expect(requests).toBe(2);
});
