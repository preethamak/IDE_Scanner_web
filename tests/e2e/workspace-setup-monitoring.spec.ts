import { expect, test, type Page } from "@playwright/test";

const user = {
  id: "user-1",
  email: "reviewer@example.com",
  provider: "cloudflare",
};
const extensionId = "GitHub.copilot";
const version = "1.388.0";
const scanId = "11111111-1111-4111-8111-111111111111";
const digest = "a".repeat(64);
const selection = { extension_id: extensionId, version, registry: "vs-marketplace" };

function summary(registry = "vs-marketplace", scanVersion = version) {
  return {
    extension: { id: extensionId, registry },
    scan: {
      id: scanId, extension_id: extensionId, version: scanVersion,
      artifact_sha256: digest, analysis_status: "complete", coverage_percent: 100,
      artifact_identity: { registry, extension_id: extensionId, version: scanVersion, sha256: digest, original_registry_artifact: true },
      analysis_coverage: { required_providers_complete: true },
      report_notice_availability: "available", assessment_current: true,
    },
  };
}

const confirmed = {
  extension_id: extensionId, registry: "vs-marketplace", baseline_version: version,
  baseline_scan_id: scanId, baseline_artifact_sha256: digest, monitoring_state: "monitoring",
};
const pending = {
  extension_id: extensionId, registry: "vs-marketplace", requested_baseline_version: version,
  baseline_version: null, baseline_scan_id: null, baseline_artifact_sha256: null, monitoring_state: "baseline_pending",
};

async function installSetup(
  page: Page,
  { product = summary() as unknown, status = 201, response = confirmed as unknown, includeOpenVsx = false, pinned = false } = {},
) {
  const watchRequests: unknown[] = [];
  let productReads = 0;
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const json = (body: unknown, httpStatus = 200) =>
      route.fulfill({ status: httpStatus, contentType: "application/json", body: JSON.stringify(body) });

    if (path === "/api/auth/session") return json({ user });
    if (path === "/api/teams") return json({
      teams: [{ id: "team-1", name: "Security", slug: "security", role: "owner" }],
    });
    if (path === "/api/teams/team-1/alerts") return json({ alerts: [] });
    if (path === "/api/teams/team-1/decisions") return json({ decisions: [] });
    if (path === "/api/teams/team-1/members") return json({ members: [] });
    if (path === "/api/teams/team-1/watchlist") {
      if (request.method() === "POST") {
        watchRequests.push(request.postDataJSON());
        return json(response, status);
      }
      return json({
        items: [],
        health: {
          status: "healthy", last_checked_at: "2026-10-15T00:00:00.000Z",
          next_check_at: "2026-10-15T06:00:00.000Z", cadence_hours: 6, error: null,
        },
      });
    }
    if (path === "/api/teams/team-1/notification-channels") {
      return json({ channels: [], deliveries: [], digest_deliveries: [], configured: false });
    }
    if (path === "/api/teams/team-1/monitoring-preferences") return json({});
    if (path === "/api/teams/team-1/badges") return json({ badges: [] });
    if (path === "/api/teams/team-1/release-events") return json({ events: [] });
    if (path === "/api/marketplace/search") {
      const marketplace = {
        ...selection, display_name: "GitHub Copilot", publisher: "GitHub",
        publisher_verified: true, match_reason: "exact_identity", icon_url: "",
        install_count: 1, rating_count: 0, rating_average: 0,
      };
      const openVsx = { ...marketplace, registry: "openvsx" };
      return json({
        query: extensionId, exact_match: marketplace,
        ...(includeOpenVsx ? { exact_matches: [marketplace, openVsx] } : {}),
        matching_extensions: [], related_extensions: [], matching_publishers: [],
      });
    }
    if (path === `/api/extensions/${extensionId}`) {
      productReads++;
      return json(product);
    }
    // Never reach a real workspace write, provider or report endpoint.
    return json({}, 404);
  });

  await page.goto(pinned
    ? `/workspace?setup=team-1&intent=monitor&extension=${extensionId}&version=${version}&scanId=${scanId}`
    : `/workspace?setup=team-1&extension=${extensionId}`);
  if (pinned) {
    await expect(page.getByRole("heading", { name: "Monitor your selected release." })).toBeVisible();
    await expect(page.getByRole("link", { name: "Open selected report" })).toBeVisible();
  } else {
    await expect(page.getByRole("heading", { name: "Choose your first extension." })).toBeVisible();
    if (includeOpenVsx) {
      await expect(page.getByRole("link", { name: /Open profile:.*Open VSX/i })).toBeVisible();
      await expect(page.getByRole("button", { name: /Choose release:.*Open VSX/i })).toHaveCount(0);
    }
    await page.getByRole("button", { name: /Choose release:.*VS Marketplace/i }).click();
    await expect(page.getByText(`${extensionId}@${version} · VS Marketplace`, { exact: true })).toBeVisible();
  }
  await page.getByRole("button", { name: "Start monitoring" }).click();
  return { watchRequests, productReads: () => productReads };
}


test("guided setup confirms a matching published Marketplace baseline", async ({ page }) => {
  const { watchRequests, productReads } = await installSetup(page);
  await expect(page.getByText("Baseline established", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Security is monitoring its first extension." })).toBeVisible();
  expect(watchRequests).toEqual([{ ...selection, baseline_scan_id: scanId }]);
  expect(productReads()).toBe(1);
});

for (const [label, product] of [
  ["another registry", summary("openvsx")],
  ["a later release", summary("vs-marketplace", "2.0.0")],
  ["no evidence", null],
] as const) {
  test(`guided setup does not borrow an analysis baseline from ${label}`, async ({ page }) => {
    const { watchRequests } = await installSetup(page, { product, response: pending });
    await expect(page.getByText("A scan is needed before you can compare updates", { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Open this version to run a scan" })).toHaveAttribute("href", `/extensions/${extensionId}/versions/${version}`);
    await expect(page.getByText("Baseline established", { exact: true })).toHaveCount(0);
    expect(watchRequests).toEqual([selection]);
  });
}

for (const status of [409, 503, 507]) {
  test(`guided setup never downgrades a failed exact watch POST (${status})`, async ({ page }) => {
    const error = "The selected baseline could not be saved.";
    const { watchRequests } = await installSetup(page, { status, response: { error } });
    if (status >= 500) {
      await expect(page.getByText(`${error} Monitoring could not be confirmed. Open the workspace to refresh status before trying again.`, { exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Start monitoring" })).toBeDisabled();
      await expect(page.getByRole("button", { name: "Open workspace to check status" })).toBeVisible();
    } else {
      await expect(page.getByText(error, { exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Start monitoring" })).toBeEnabled();
    }
    await expect(page.getByText("Monitoring started", { exact: true })).toHaveCount(0);
    expect(watchRequests).toEqual([{ ...selection, baseline_scan_id: scanId }]);
  });
}

test("guided setup stops on unverified receipts before any retry", async ({ page }) => {
  const { watchRequests } = await installSetup(page, { response: { ...confirmed, registry: "openvsx" } });
  await expect(page.getByText("Monitoring could not be confirmed. Open the workspace to refresh status before trying again.", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Start monitoring" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Open workspace to check status" })).toBeEnabled();
  await expect(page.getByText("Monitoring started", { exact: true })).toHaveCount(0);
  expect(watchRequests).toEqual([{ ...selection, baseline_scan_id: scanId }]);
});

test("guided setup cannot promote a legacy receipt to confirmation", async ({ page }) => {
  const { watchRequests } = await installSetup(page, { product: null, response: { extension_id: extensionId, monitoring_state: "baseline_pending", baseline_version: null } });
  await expect(page.getByRole("button", { name: "Start monitoring" })).toBeDisabled();
  await expect(page.getByText("Monitoring started", { exact: true })).toHaveCount(0);
  expect(watchRequests).toEqual([selection]);
});

test("pinned guided setup preserves the selected report when receipt differs", async ({ page }) => {
  const { watchRequests, productReads } = await installSetup(page, {
    pinned: true,
    response: { ...confirmed, baseline_scan_id: "22222222-2222-4222-8222-222222222222" },
  });
  await expect(page.getByText("The workspace did not confirm this exact scan as its baseline. Your selected release has been kept; open its report or refresh workspace status before trying again.", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Monitor your selected release." })).toBeVisible();
  await expect(page.getByRole("link", { name: "Open selected report" })).toHaveAttribute("href", `/extensions/${extensionId}/versions/${version}/scans/${scanId}`);
  await expect(page.getByRole("button", { name: "Start monitoring" })).toBeDisabled();
  expect(watchRequests).toEqual([{ extension_id: extensionId, version, baseline_scan_id: scanId }]);
  expect(productReads()).toBe(0);
});
