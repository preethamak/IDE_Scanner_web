import { expect, test } from "@playwright/test";

test("publisher README renders permitted Markdown but strips active HTML", async ({ page }) => {
  const source = [
    "### Publisher fixture", "", "**Safe formatted text**", "",
    "[Documentation](https://example.com/docs)", "",
    '<img src="/missing-fixture-image" onerror="window.markdownExecuted=true">',
    '<script>window.markdownExecuted=true</script>',
    '<a href="javascript:window.markdownExecuted=true">Unsafe link</a>',
  ].join("\n");
  await page.route("**/api/extensions/GitHub.copilot/versions/*/readme?*", route => route.fulfill({ json: { content: source } }));
  await page.goto("/extensions/GitHub.copilot");
  await page.locator("#documentation summary").click();
  const markdown = page.locator("#documentation .ds-markdown");
  await expect(markdown.getByRole("heading", { name: "Publisher fixture" })).toBeVisible();
  await expect(markdown.locator("strong")).toHaveText("Safe formatted text");
  await expect(markdown.getByRole("link", { name: "Documentation" })).toHaveAttribute("href", "https://example.com/docs");
  await expect(markdown.locator("script, [onerror], a[href^='javascript:']")).toHaveCount(0);
  await expect(markdown.getByText("Unsafe link")).toBeVisible();
  expect(await page.evaluate(() => Boolean((window as Window & { markdownExecuted?: boolean }).markdownExecuted))).toBe(false);
});
