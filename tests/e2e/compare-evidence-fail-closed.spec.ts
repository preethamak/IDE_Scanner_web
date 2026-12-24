import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

const product = {
  extension: { id: "example.verified", display_name: "Verified example", publisher: "Example" },
  versions: ["3.0.0", "2.0.0", "1.0.0"].map((version) => ({ version, latest_scan_id: `latest-${version}` })),
};

test("mobile compare preserves the target and requires selection when a named baseline is absent", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("**/api/extensions/example.verified", (route) => route.fulfill({ json: product }));
  const requests: URLSearchParams[] = [];
  await page.route("**/api/extensions/example.verified/compare?*", (route) => {
    requests.push(new URL(route.request().url()).searchParams);
    return route.fulfill({ json: {
      comparable: true,
      from: { scan_id: "manual-baseline" },
      to: { scan_id: "available-target" },
    } });
  });

  await page.goto("/compare?extension=example.verified&from=1.5.0&fromScanId=missing-baseline&to=3.0.0&toScanId=available-target");
  const baseline = page.getByLabel("Comparison baseline");
  const compare = page.getByRole("button", { name: "Compare releases", exact: true });
  await expect(baseline).toHaveValue("");
  await expect(page.getByLabel("Release to inspect")).toHaveValue("3.0.0");
  await expect(page.getByRole("alert").filter({ hasText: "The requested baseline (1.5.0) is unavailable" })).toBeVisible();
  await expect(compare).toBeDisabled();
  expect(requests).toHaveLength(0);

  await baseline.selectOption("1.0.0");
  await compare.click();
  await expect(page.locator(".comparisonResult")).toContainText("Comparing 1.0.0 with 3.0.0");
  await expect(page.getByRole("alert").filter({ hasText: "The requested baseline" })).toHaveCount(0);
  expect(requests).toHaveLength(1);
  expect(requests[0].get("from")).toBe("1.0.0");
  expect(requests[0].has("fromScanId")).toBe(false);
  expect(requests[0].get("toScanId")).toBe("available-target");
});

test("an unavailable pinned scan links to the version summary, not another exact report", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route("**/api/extensions/example.verified", (route) => route.fulfill({ json: product }));
  await page.route("**/api/extensions/example.verified/compare?*", (route) => {
    expect(new URL(route.request().url()).searchParams.get("toScanId")).toBe("missing-target");
    return route.fulfill({ json: {
      comparable: false,
      missing: ["3.0.0"],
      reason: "Both exact versions must complete Deep Scan before a comparison can be generated.",
      from: { scan_id: "available-baseline", decision: "allow" },
      to: { scan_id: null },
    } });
  });

  await page.goto("/compare?extension=example.verified&from=2.0.0&to=3.0.0&toScanId=missing-target");
  await page.getByRole("button", { name: "Compare releases", exact: true }).click();

  const result = page.locator(".comparisonResult");
  await expect(result.getByText("Not comparable yet")).toBeVisible();
  const baseline = result.locator(".releaseCard").filter({ hasText: "Baseline" });
  await expect(baseline.getByRole("link", { name: "Open scan report" })).toHaveAttribute("href", "/extensions/example.verified/versions/2.0.0/scans/available-baseline");
  const target = result.locator(".releaseCard").filter({ hasText: "Decision release" });
  await expect(target.getByText("SCAN EVIDENCE UNAVAILABLE")).toBeVisible();
  await expect(target.getByRole("link", { name: "Open version summary" })).toHaveAttribute("href", "/extensions/example.verified/versions/3.0.0");
  await expect(target.getByRole("link", { name: "Open scan report" })).toHaveCount(0);
});

test("corrected exact Allow stays historical and exposes the notice in an accessible mobile comparison", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("**/api/extensions/example.verified", (route) => route.fulfill({ json: product }));
  await page.route("**/api/extensions/example.verified/compare?*", (route) => {
    const query = new URL(route.request().url()).searchParams;
    expect(query.get("fromScanId")).toBe("exact-baseline");
    expect(query.get("toScanId")).toBe("exact-corrected");
    return route.fulfill({ json: {
      comparable: true, from: { scan_id: "exact-baseline", decision: "allow", assessment_state: "notice_clear", assessment_current: true, detail_state: "complete" },
      to: { scan_id: "exact-corrected", decision: "allow", assessment_state: "corrected", assessment_current: false, detail_state: "complete", report_notice: { state: "corrected", public_note: "Synthetic correction: prior verdict withdrawn." } },
      changes: { outcome: { decision: { from: "allow", to: "allow", changed: false } } },
      attribution: { evidence_changes: true, provenance_known: true, note: "Fixture scanner provenance." },
      recommendation: "needs human review", note: "Historical evidence is not a current approval.",
    } });
  });
  await page.goto("/compare?extension=example.verified&from=2.0.0&fromScanId=exact-baseline&to=3.0.0&toScanId=exact-corrected");
  await page.getByRole("button", { name: "Compare releases", exact: true }).click();
  const result = page.locator(".comparisonResult");
  await expect(result.getByRole("status")).toContainText("Historical evidence only");
  const baseline = result.locator(".releaseCard").filter({ hasText: "Baseline" });
  await expect(baseline.getByText("No active correction notice", { exact: true })).toBeVisible();
  const target = result.locator(".releaseCard").filter({ hasText: "Decision release" });
  await expect(target.getByText("HISTORICAL ALLOW", { exact: true })).toBeVisible();
  await expect(target.getByText("Assessment corrected", { exact: true })).toBeVisible();
  await expect(target.getByText("Synthetic correction: prior verdict withdrawn.")).toBeVisible();
  await expect(target.getByText("ALLOW", { exact: true })).toHaveCount(0);
  await expect(target.getByRole("link", { name: "Open scan report" })).toHaveAttribute("href", "/extensions/example.verified/versions/3.0.0/scans/exact-corrected");
  await expect(result.getByText("Needs human review.")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const accessibility = await new AxeBuilder({ page }).include(".comparisonResult").withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(accessibility.violations.filter(violation => violation.impact === "serious" || violation.impact === "critical")).toEqual([]);
});

test("summary-only exact report displays unavailable details rather than false zero counts or removal delta", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("**/api/extensions/example.verified", route => route.fulfill({ json: product }));
  await page.route("**/api/extensions/example.verified/compare?*", route => route.fulfill({ json: {
    comparable: false, reason: "At least one exact scan has only summary or unverified detail. File, finding and dependency differences are unavailable.",
    from: { scan_id: "full", decision: "allow", assessment_state: "notice_clear", detail_state: "complete", findings: 1, files: 10 },
    to: { scan_id: "compact", decision: "allow", assessment_state: "notice_clear", detail_state: "summary_only", findings: null, files: null, dependencies: null },
    recommendation: "needs human review",
  } }));
  await page.goto("/compare?extension=example.verified&from=2.0.0&to=3.0.0&toScanId=compact");
  await page.getByRole("button", { name: "Compare releases", exact: true }).click();
  const result = page.locator(".comparisonResult");
  await expect(result.getByText("Not comparable yet")).toBeVisible();
  const target = result.locator(".releaseCard").filter({ hasText: "Decision release" });
  await expect(target.getByText("HISTORICAL ALLOW", { exact: true })).toBeVisible();
  await expect(target.getByText("Detailed report evidence unavailable")).toBeVisible();
  await expect(target.getByRole("link", { name: "Open scan report" })).toHaveAttribute("href", "/extensions/example.verified/versions/3.0.0/scans/compact");
  await expect(target.locator("dd").filter({ hasText: "—" })).toHaveCount(3);
  await expect(result.locator(".deltaStrip")).toHaveCount(0);
});
