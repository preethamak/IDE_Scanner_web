import { expect, test } from "@playwright/test";

test("desktop More uses ordinary links and restores focus on Escape", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/registry");
  const nav = page.getByRole("navigation", { name: "Primary navigation" });
  const toggle = nav.getByRole("button", { name: "More", exact: true });
  const panel = nav.locator("#more-menu");
  const first = panel.getByRole("link", { name: /MCP for AI/ });

  await expect(toggle).toHaveAttribute("aria-controls", "more-menu");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(first).toBeHidden();
  await toggle.focus();
  await page.keyboard.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(first).toBeVisible();
  await expect(panel).not.toHaveAttribute("role", "menu");
  await page.keyboard.press("Tab");
  await expect(first).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(first).toBeHidden();
  await expect(toggle).toBeFocused();

  // Escape outside the open panel must not move focus back to More.
  await page.keyboard.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  const registry = nav.getByRole("link", { name: "Registry", exact: true });
  await registry.focus();
  await page.keyboard.press("Escape");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(registry).toBeFocused();
});

test("phone navigation discloses the route links, closes on Escape and can be reopened", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/registry");
  const nav = page.getByRole("navigation", { name: "Primary navigation" });
  const toggle = nav.getByRole("button", { name: /navigation/ });
  const panel = nav.locator("#mobile-nav-panel");
  const first = panel.getByRole("link", { name: /Extension Registry/ });

  await expect(toggle).toHaveAttribute("aria-controls", "mobile-nav-panel");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(first).toBeHidden();
  await toggle.focus();
  await page.keyboard.press("Space");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(first).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(first).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(first).toBeHidden();
  await expect(toggle).toBeFocused();
  await page.keyboard.press("Enter");
  await panel.getByRole("link", { name: /Compare releases/ }).click();
  await expect(page).toHaveURL(/\/compare$/);
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
});
