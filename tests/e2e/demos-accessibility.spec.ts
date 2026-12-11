import { expect, test } from "@playwright/test";

test("mobile visitors can identify demo players without automatic playback", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/demos");

  const players = page.locator("video");
  const titles = ["Review a release change.", "Audit local extensions", "Spot a permission change"];
  await expect(players).toHaveCount(titles.length);

  for (const [index, title] of titles.entries()) {
    const player = players.nth(index);
    await expect(player).toHaveAccessibleName(title);
    await expect(player).toHaveAccessibleDescription(/\S+/);
    await expect(player).toHaveJSProperty("controls", true);
    await expect(player).toHaveJSProperty("autoplay", false);
    await expect(player).toHaveJSProperty("loop", false);
    await expect(player).toHaveJSProperty("paused", true);
  }
});
