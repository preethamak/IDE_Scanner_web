import { expect, test, type Page, type Route } from "@playwright/test";

const extensionA = "Example.first";
const extensionB = "Example.second";
function event(id: string, extension_id: string, target_version: string) {
  return { id, extension_id, target_version, baseline_version: "1.0.0", state: "comparison_ready", error: null };
}
const first = event("event-a", extensionA, "2.0.0");
const second = event("event-b", extensionB, "3.0.0");
const queue = (page: Page) => page.getByRole("region", { name: "Release-change queue" });
const comparison = (page: Page) => page.getByRole("region", { name: "Selected release comparison" });
const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
function available(selected: ReturnType<typeof event>) {
  return {
    event: selected,
    comparison_available: true,
    from: { version: selected.baseline_version, decision: "allow", severity: "LOW" },
    to: { version: selected.target_version, decision: "review", severity: "HIGH" },
    changes: {
      capabilities: { added: ["network"], removed: [] },
      findings: { added: [{ rule_id: "example" }], total_added: 250, removed: [], total_removed: 0 },
      dependencies: { added: [], removed: [], total_added: 0, total_removed: 0 },
      files: { added: [], removed: [], changed: [], total_added: 0, total_removed: 0, total_changed: 0 },
    },
  };
}
function deferred() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  return { wait, release };
}

async function install(page: Page, releaseHandler: (route: Route, eventId: string | null) => Promise<void>) {
  const user = { id: "user-1", email: "reviewer@example.com", provider: "cloudflare" };
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/auth/session") return json(route, { user });
    if (path === "/api/teams") return json(route, { teams: [{ id: "team-1", name: "Security", slug: "security", role: "owner" }] });
    if (path === "/api/teams/team-1/alerts") return json(route, { alerts: [] });
    if (path === "/api/teams/team-1/decisions") return json(route, { decisions: [] });
    if (path === "/api/teams/team-1/members") return json(route, { members: [] });
    if (path === "/api/teams/team-1/watchlist") return json(route, { items: [], health: { status: "unknown", last_checked_at: null, next_check_at: null, cadence_hours: 6, error: null } });
    if (path === "/api/teams/team-1/notification-channels") return json(route, { channels: [], deliveries: [], digest_deliveries: [], configured: false });
    if (path === "/api/teams/team-1/monitoring-preferences") return json(route, {});
    if (path === "/api/teams/team-1/badges") return json(route, { badges: [] });
    if (path === "/api/teams/team-1/release-events") return releaseHandler(route, null);
    if (path.startsWith("/api/teams/team-1/release-events/")) return releaseHandler(route, path.split("/").at(-1)!);
    return json(route, {}, 404);
  });
  await page.goto("/workspace?view=inbox");
  await expect(queue(page).getByText(extensionA, { exact: true })).toBeVisible();
}

test("review inbox ties an unavailable comparison to the selected release without inventing outcomes", async ({ page }) => {
  await install(page, async (route, id) => id
    ? json(route, { event: first, comparison_available: false, comparison_error: "Normalized immutable scan evidence is missing." })
    : json(route, { events: [first] }));
  await queue(page).getByRole("button", { name: `View comparison for ${extensionA} 2.0.0` }).click();
  await expect(comparison(page)).toContainText(extensionA);
  await expect(comparison(page)).toContainText("1.0.0 → 2.0.0");
  await expect(comparison(page)).toContainText("Normalized immutable scan evidence is missing.");
  await expect(comparison(page)).toContainText("No comparison or approval has been confirmed.");
  await expect(comparison(page)).not.toContainText("Recorded scan outcomes");
  await expect(comparison(page)).not.toContainText("unknown / unknown");
});

test("review inbox rejects comparison responses for another event or release", async ({ page }) => {
  let requests = 0;
  await install(page, async (route, id) => {
    if (!id) return json(route, { events: [first] });
    requests++;
    return json(route, requests === 1 ? available(second) : { ...available(first), to: { version: "9.0.0" } });
  });
  for (let index = 0; index < 2; index++) {
    await queue(page).getByRole("button", { name: `View comparison for ${extensionA} 2.0.0` }).click();
    await expect(queue(page).getByText(/Example.first@2.0.0 could not be verified/)).toBeVisible();
    await expect(comparison(page)).toHaveCount(0);
  }
  expect(requests).toBe(2);
});

test("an older delayed comparison cannot overwrite the newly selected release", async ({ page }) => {
  const started = deferred();
  const finish = deferred();
  const settled = deferred();
  await install(page, async (route, id) => {
    if (!id) return json(route, { events: [first, second] });
    if (id === first.id) {
      started.release();
      await finish.wait;
      try { await json(route, available(first)); } catch { /* client canceled the old request */ }
      finally { settled.release(); }
      return;
    }
    return json(route, available(second));
  });
  try {
    await queue(page).getByRole("button", { name: `View comparison for ${extensionA} 2.0.0` }).click();
    await started.wait;
    await queue(page).getByRole("button", { name: `View comparison for ${extensionB} 3.0.0` }).click();
    await expect(comparison(page)).toContainText(extensionB);
    await expect(comparison(page)).toContainText("1.0.0 → 3.0.0");
    await expect(comparison(page)).toContainText("250 findings");
    await expect(comparison(page)).toContainText("Historical evidence, not a current approval.");
    await expect(comparison(page)).toContainText("Recorded differences; evidence may be incomplete.");
    finish.release();
    await settled.wait;
    await expect(comparison(page)).toContainText(extensionB);
    await expect(comparison(page)).not.toContainText(extensionA);
  } finally { finish.release(); }
});

test("refresh removes stale comparison and rows even if an old response finishes after the refresh", async ({ page }) => {
  let reads = 0;
  const started = deferred();
  const finish = deferred();
  const settled = deferred();
  await install(page, async (route, id) => {
    if (!id) return json(route, { events: ++reads === 1 ? [first] : [] });
    started.release();
    await finish.wait;
    try { await json(route, available(first)); } catch { /* client canceled the old request */ }
    finally { settled.release(); }
  });
  try {
    await queue(page).getByRole("button", { name: `View comparison for ${extensionA} 2.0.0` }).click();
    await started.wait;
    await queue(page).getByRole("button", { name: "Refresh release queue" }).click();
    await expect(queue(page).getByText("No recorded release changes.")).toBeVisible();
    await expect(queue(page).getByText(/not confirmation that every watched version is current/)).toBeVisible();
    finish.release();
    await settled.wait;
    await expect(comparison(page)).toHaveCount(0);
    await expect(queue(page).getByText(extensionA, { exact: true })).toHaveCount(0);
  } finally { finish.release(); }
});

test("malformed or failed refresh is not an empty or successful queue", async ({ page }) => {
  let reads = 0;
  await install(page, async (route, id) => {
    if (id) return json(route, available(first));
    reads++;
    return json(route, reads === 1 ? { events: [first] } : { events: null });
  });
  await queue(page).getByRole("button", { name: `View comparison for ${extensionA} 2.0.0` }).click();
  await expect(comparison(page)).toBeVisible();
  await queue(page).getByRole("button", { name: "Refresh release queue" }).click();
  await expect(queue(page).getByText(/release queue could not be loaded/)).toBeVisible();
  await expect(queue(page).getByText("No recorded release changes.")).toHaveCount(0);
  await expect(queue(page).getByText(extensionA, { exact: true })).toHaveCount(0);
  await expect(comparison(page)).toHaveCount(0);
});

test("malformed comparison display fields fail closed without crashing the inbox", async ({ page }) => {
  const invalidDetails = [
    { ...available(first), changes: [] },
    { ...available(first), from: { version: first.baseline_version, decision: { nested: "allow" } } },
    { ...available(first), to: { version: first.target_version, severity: { nested: "HIGH" } } },
    { ...available(first), changes: { capabilities: { added: [{ nested: "network" }] } } },
    { event: first, comparison_available: false, comparison_error: { nested: "Unavailable" } },
  ];
  let requests = 0;
  await install(page, async (route, id) => id
    ? json(route, invalidDetails[requests++])
    : json(route, { events: [first] }));
  for (let index = 0; index < invalidDetails.length; index++) {
    await queue(page).getByRole("button", { name: `View comparison for ${extensionA} 2.0.0` }).click();
    await expect(queue(page).getByText(/Example.first@2.0.0 could not be verified/)).toBeVisible();
    await expect(comparison(page)).toHaveCount(0);
  }
  expect(requests).toBe(invalidDetails.length);
});
