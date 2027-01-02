import { expect, test } from "@playwright/test";

test("first-visit optional analytics cannot interrupt a mobile release link", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  let tagRequests = 0;
  await page.route("https://www.googletagmanager.com/gtag/js?*", async route => {
    tagRequests++;
    await route.fulfill({ contentType: "application/javascript", body: "/* no analytics transmitted */" });
  });
  await page.route("**/api/public/report-notices?*", route => route.fulfill({ json: { notice: null } }));

  // Hold client scripts so this interaction starts on the SSR page,
  // then finish hydration during the active mouse gesture.
  let releaseScripts!: () => void;
  const scriptsReady = new Promise<void>(resolve => { releaseScripts = resolve; });
  await page.route(/\/_next\/static\/.*\.js(?:\?.*)?$/, async route => {
    await scriptsReady;
    await route.continue();
  });
  try {
    await page.goto("/extensions/GitHub.copilot", { waitUntil: "commit" });
    const action = page.getByRole("link", { name: "Read Analysis Report" });
    await expect(action).toBeVisible();
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await action.scrollIntoViewIfNeeded();
    const before = await action.boundingBox();
    expect(before).not.toBeNull();
    const x = before!.x + before!.width / 2;
    const y = before!.y + before!.height / 2;
    const consent = page.getByRole("complementary", { name: "Analytics cookie consent" });
    await expect(consent).toHaveCount(0);
    await page.mouse.move(x, y);
    await page.mouse.down();
    releaseScripts();
    await expect(consent).toBeVisible();
    expect(tagRequests).toBe(0);
    expect(await page.evaluate(() => localStorage.getItem("guardrails-consent"))).toBeNull();
    await expect(action).toBeVisible();
    expect(await action.boundingBox()).toEqual(before);
    expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest("a")?.textContent?.trim(), { x, y })).toBe("Read Analysis Report");
    await page.mouse.up();
    await expect(page).toHaveURL(/\/extensions\/GitHub\.copilot\/versions\/1\.388\.0$/, { timeout: 20_000 });
    await expect(consent.getByRole("button", { name: "Allow analytics", exact: true })).toBeVisible();
    await consent.getByRole("button", { name: "Continue without", exact: true }).click();
    await expect.poll(() => page.evaluate(() => localStorage.getItem("guardrails-consent"))).toBe("denied");
    await expect(consent).toHaveCount(0);
    expect(tagRequests).toBe(0);
  } finally {
    releaseScripts();
  }
});

test("optional analytics is accessible and stays off until a mobile visitor opts in", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  let tagRequests = 0;
  await page.route("https://www.googletagmanager.com/gtag/js?*", async route => {
    tagRequests++;
    await route.fulfill({ contentType: "application/javascript", body: "/* no analytics transmitted */" });
  });
  await page.goto("/extensions/GitHub.copilot");
  const consent = page.getByRole("complementary", { name: "Analytics cookie consent" });
  await expect(consent).toBeVisible();
  await expect(page.getByRole("link", { name: "Analytics settings" })).toHaveAttribute("href", "/privacy#analytics");
  expect(await page.evaluate(() => localStorage.getItem("guardrails-consent"))).toBeNull();
  expect(tagRequests).toBe(0);
  await consent.getByRole("button", { name: "Allow analytics", exact: true }).click();
  await expect.poll(() => tagRequests).toBe(1);
  await expect.poll(() => page.evaluate(() => localStorage.getItem("guardrails-consent"))).toBe("granted");
  await expect(consent).toHaveCount(0);
});
