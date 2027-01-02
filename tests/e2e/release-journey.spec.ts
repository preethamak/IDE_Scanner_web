import { expect, test, type Locator } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

async function readableAction(action: Locator) {
  await expect(action).toBeVisible();
  const contrast = await action.evaluate((node) => {
    const style = getComputedStyle(node);
    const luminance = (color: string) => {
      const parts = color.match(/[\d.]+/g)!.map(Number);
      if (parts[3] === 0) throw Error("Missing action surface");
      const channels = parts.slice(0, 3).map((v) => {
        const value = v / 255;
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
    };
    const text = luminance(style.color);
    const bg = luminance(style.backgroundColor);
    return (Math.max(text, bg) + 0.05) / (Math.min(text, bg) + 0.05);
  });
  expect(contrast).toBeGreaterThanOrEqual(4.5);
}

const profile = "/extensions/GitHub.copilot";
test("a profile links to versions and its publisher without JavaScript", async ({ browser, baseURL }) => {
  const page = await browser.newPage({ baseURL, javaScriptEnabled: false });
  try {
    await page.goto(profile);
    await expect(page.locator("h1")).toHaveCount(1);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      "href",
      "https://abscissa.dev" + profile,
    );
    const links = await page
      .locator("#versions a")
      .evaluateAll((nodes) => nodes.map((n) => n.getAttribute("href")));
    expect(links).toContain(profile + "/versions/1.388.0");
    expect(new Set(links).size).toBe(links.length);
    await expect(page.locator("#documentation a").filter({ hasText: "Open the publisher" })).toHaveAttribute(
      "href",
      /^https:\/\//,
    );
  } finally {
    await page.close();
  }
});

for (const width of [360, 1366]) {
  test(`readable profile, public summary and saved scan at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(profile);
    const fit = async () => {
      await expect(page.locator("h1")).toHaveCount(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    };
    const review = page.getByRole("link", { name: "Read Analysis Report", exact: true });
    await readableAction(review);
    await fit();
    const violations = await new AxeBuilder({ page }).withRules(["color-contrast"]).analyze();
    expect(violations.violations.flatMap((v) => v.nodes.map((n) => [n.target, n.failureSummary]))).toEqual(
      [],
    );
    await review.click();
    const signIn = page.getByRole("link", { name: /Open Full Analysis/i });
    await readableAction(signIn);
    await fit();
    const path = (await signIn.getAttribute("href"))!;
    expect(path.startsWith(profile + "/versions/1.388.0/scans/")).toBe(true);
    await page.goto(path);
    await expect(page).toHaveURL(url => url.pathname === path);
    const next = page.getByRole("region", { name: "Security outcome" }).getByRole("link");
    await readableAction(next);
    await fit();
    const target = await next.getAttribute("href");
    expect(["#alerts", "#capabilities", "#coverage", "#report-workflow"]).toContain(target);
    await next.click();
    await expect.poll(() => new URL(page.url()).hash).toBe(target);
    if (target !== "#report-workflow") {
      await expect(page.locator(".dossierRail [aria-current=location]")).toHaveAttribute("href", target!);
    } else {
      await expect(page.locator("#report-workflow")).toBeInViewport();
    }
    const tabs = page.locator(".dossierRail a");
    const names = await tabs.evaluateAll((links) => links.map(link => (link as HTMLAnchorElement).hash.slice(1)));
    expect(names).toHaveLength(12);
    const issues: unknown[] = [];
    for (const section of names) {
      if (width < 820) {
        await page.locator(".dossierRail select").selectOption(section);
      } else {
        await page.locator(`.dossierRail a[href="#${section}"]`).click();
      }
      await expect(page.locator(".dossierRail [aria-current=location]")).toHaveAttribute("href", "#" + section);
      await fit();
      const audit = await new AxeBuilder({ page })
        .include(section === "overview" ? "main" : "#report-evidence")
        .withRules(["color-contrast"])
        .analyze();
      for (const rule of audit.violations) {
        for (const node of rule.nodes) issues.push([section, node.target, node.failureSummary]);
      }
    }
    expect(issues).toEqual([]);
  });
}

test("profile monitoring pins the exact release through sign-in without writing to a team", async ({ page, request }) => {
  const data = await (await request.get("http://127.0.0.1:8766/summary.json")).json();
  const extension = data.catalog.find((item: { id: string }) => item.id === "e2e.marketplace-monitor-profile");
  const published = data.inventory.items.find((item: { extension_id: string; version: string }) => item.extension_id === extension.id && item.version === extension.latest_version);
  const target = `/workspace?${new URLSearchParams({ intent: "monitor", extension: extension.id, version: published.version, scanId: published.scan_id })}`;
  const teamWrites: string[] = [];
  await page.route("**/api/teams/**", route => {
    if (route.request().method() !== "GET") teamWrites.push(route.request().url());
    return route.fulfill({ json: {}, status: 403 });
  });
  await page.goto("/extensions/e2e.marketplace-monitor-profile");
  const action = page.getByRole("link", { name: "Choose workspace to monitor this release" });
  await expect(action).toHaveAttribute("href", target);
  await action.click();
  await expect(page).toHaveURL(url => url.pathname + url.search === target);
  await expect(page.getByText(`${extension.id}@${published.version}`, { exact: true })).toBeVisible();
  const signIn = page.getByRole("link", { name: "Create your workspace" });
  await expect(signIn).toHaveAttribute("href", `/account?next=${encodeURIComponent(target)}`);
  await signIn.click();
  await expect(page).toHaveURL(/\/account\?next=/);
  expect(new URL(page.url()).searchParams.get("next")).toBe(target);
  expect(teamWrites).toEqual([]);
});

for (const [id, label, target] of [
  ["e2e.guest-scan", "Choose a release to watch", "/monitor?extension=e2e.guest-scan"],
  ["GitHub.copilot", "Choose a release to watch", "/monitor?extension=GitHub.copilot"],
  ["e2e.openvsx-profile", "Manage workspace watches", "/monitor"],
] as const) {
  test(`${id} reaches monitoring without an inferred exact baseline`, async ({ page }) => {
    const writes: string[] = [];
    await page.route("**/api/teams/**", route => {
      if (route.request().method() !== "GET") writes.push(route.request().url());
      return route.fulfill({ json: {}, status: 403 });
    });
    await page.goto(`/extensions/${id}`);
    const action = page.getByRole("link", { name: label });
    await expect(action).toHaveAttribute("href", target);
    await action.click();
    await expect(page).toHaveURL(url => url.pathname + url.search === target);
    await expect(page.getByRole("link", { name: "Create free workspace" })).toHaveAttribute("href", `/account?next=${encodeURIComponent(target)}`);
    expect(writes).toEqual([]);
  });
}

test("signed-in profile opens the selected report in a workspace before a team mutation", async ({ page }) => {
  const writes: string[] = [];
  await page.route("**/api/**", route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === "/api/auth/session") return route.fulfill({ json: { user: { id: "fixture-user", email: "fixture@example.test", provider: "cloudflare" } } });
    if (path === "/api/teams") return route.fulfill({ json: { teams: [
      { id: "team-1", name: "First workspace", slug: "first", role: "owner" },
      { id: "team-2", name: "Second workspace", slug: "second", role: "owner" },
    ] } });
    if (path.startsWith("/api/teams/")) {
      if (req.method() !== "GET") { writes.push(path); return route.fulfill({ status: 403, json: {} }); }
      return route.fulfill({ json: { alerts: [], decisions: [], members: [], items: [], channels: [], deliveries: [], badges: [] } });
    }
    return route.fulfill({ status: 404, json: {} });
  });
  await page.goto("/extensions/e2e.marketplace-monitor-profile");
  const action = page.getByRole("link", { name: "Choose workspace to monitor this release" });
  const target = (await action.getAttribute("href"))!;
  const pin = new URL(target, "http://localhost").searchParams;
  await action.click();
  // The cold dev server may compile the workspace route before its session
  // and team fixtures are requested. Wait for the exact navigation and
  // authenticated workspace readiness, then assert the unchanged pin.
  await expect(page).toHaveURL(url => url.pathname + url.search === target, { timeout: 20_000 });
  await expect(page.getByRole("button", { name: /First workspace/ })).toBeVisible({ timeout: 20_000 });
  const selected = page.getByRole("region", { name: "Selected release monitoring" });
  await expect(selected).toContainText(`${pin.get("extension")}@${pin.get("version")}`);
  await expect(selected).toContainText(`Scan ${pin.get("scanId")}`);
  await expect(selected.getByRole("button", { name: "Monitor this release" })).toBeEnabled();
  expect(writes).toEqual([]);
  await page.getByRole("button", { name: /First workspace/ }).click();
  await page.getByRole("option", { name: /Second workspace/ }).click();
  await expect(page.getByRole("button", { name: /Second workspace/ })).toBeVisible();
  await expect(selected.getByRole("button", { name: "Monitor this release" })).toBeEnabled();
  expect(writes).toEqual([]);
});
