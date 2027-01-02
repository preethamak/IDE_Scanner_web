import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Serve the unchanged attested snapshot outside Next's SSR event loop. A
// self-fetch through the app server can time out while it compiles a route.
const snapshot = fileURLToPath(new URL("../public/registry-snapshot.json", import.meta.url));
const fixture = JSON.parse(readFileSync(snapshot, "utf8"));
const { catalog, inventory } = fixture;
const guest = { ...catalog.find(item => item.id === "GitHub.copilot"), id: "e2e.guest-scan",
  display_name: "Guest Scan Test Fixture", publisher: "E2E", latest_version: "1.0.0", latest_scan: null };
// Local-only two-version fixture: deliberately synthetic evidence, never added
// to the real snapshot/published cohort. This tests public compare and export.
const compareId = "e2e.compare-fixture";
const compareExtension = { ...guest, id: compareId, name: "compare-fixture", display_name: "Compare Test Fixture", latest_version: "2.0.0", registry: "vs-marketplace" };
const compareScans = ["1.0.0", "2.0.0"].map((version, index) => ({
  version, scan: {
    id: "e2e-published-v" + (index + 1), extension_id: compareId, version,
    artifact_sha256: String(index + 1).repeat(64), analysis_status: "complete",
    decision: index ? "review" : "allow", severity: index ? "MEDIUM" : "INFO",
    coverage_percent: 100, created_at: "2026-09-30T00:00:00.000Z",
  },
  findings: index ? [{ rule_id: "fixture-added-rule", title: "Added fixture rule", severity: "MEDIUM", file_refs: ["index.js"] }] : [],
  files: [{ path: "index.js", sha256: String(index + 1).repeat(64), size_bytes: 10 }],
  dependencies: [],
}));
fixture.products[compareId] = {
  extension: compareExtension, versions: compareScans.map((r, i) => ({ version: r.version, extension_id: compareId, is_latest: i === 1, latest_scan_id: r.scan.id })),
  scans: compareScans,
};
// The compact summary is readable, but the exact historical report contains
// an unsupported decision. Exercise the real page's report-contract failure
// branch, without adding this synthetic row to any published catalog.
const brokenId = "e2e.report-unavailable";
const brokenVersion = "1.0.0";
const brokenScanId = "e2e-invalid-report";
const brokenExtension = { ...compareExtension, id: brokenId, name: "report-unavailable", display_name: "Report Unavailable Fixture", latest_version: "2.0.0" };
const brokenScan = { ...compareScans[0].scan, id: brokenScanId, extension_id: brokenId, version: brokenVersion, decision: "unsupported-fixture-decision" };
fixture.products[brokenId] = {
  extension: brokenExtension,
  versions: [ { version: "2.0.0", extension_id: brokenId, is_latest: true }, { version: brokenVersion, extension_id: brokenId, latest_scan_id: brokenScanId } ],
  scans: [{ version: brokenVersion, scan: brokenScan,
    findings: [{ rule_id: "invalid-report-sentinel", title: "Invalid report evidence sentinel" }], files: [], dependencies: [] }],
};
const brokenSummary = { ...inventory.items.find(item => item.extension_id === "GitHub.copilot"),
  extension_id: brokenId, version: brokenVersion, scan_id: brokenScanId,
  artifact_sha256: brokenScan.artifact_sha256, registry: "vs-marketplace", decision: "incomplete", public_outcome: "incomplete", required_providers_complete: false,
};
// An Open VSX profile with a real-shaped synthetic scan ID must not enter
// the Marketplace-only exact monitor flow. This row only exists in /summary.
const openVsxId = "e2e.openvsx-profile";
const openVsxExtension = { ...brokenExtension, id: openVsxId, name: "openvsx-profile", display_name: "Open VSX Profile Fixture", latest_version: "1.0.0", registry: "openvsx" };
const openVsxSummary = { ...brokenSummary, extension_id: openVsxId, registry: "openvsx", scan_id: "11111111-1111-4111-8111-111111111111", artifact_identity: { registry: "openvsx" } };
// Explicit registry identity is required for exact profile monitor intent.
// The real compact snapshot lacks this evidence, so use a local-only fixture.
const exactMonitorId = "e2e.marketplace-monitor-profile";
const exactMonitorExtension = { ...openVsxExtension, id: exactMonitorId, name: "marketplace-monitor-profile", display_name: "Marketplace Monitor Fixture", registry: "vs-marketplace" };
const exactMonitorSummary = { ...openVsxSummary, extension_id: exactMonitorId, registry: "vs-marketplace", scan_id: "22222222-2222-4222-8222-222222222222", artifact_identity: { registry: "vs-marketplace", extension_id: exactMonitorId, version: "1.0.0" } };
// Local-only two-release public metadata fixture. Real snapshot rows remain unchanged;
// this exercises the profile's affordance without constructing a comparison result.
const profilePairId = "e2e.profile-comparison-pair";
const profilePairExtension = { ...exactMonitorExtension, id: profilePairId, name: "profile-comparison-pair", display_name: "Comparison Pair Metadata Fixture", latest_version: "2.0.0" };
const profilePairRows = ["1.0.0", "2.0.0"].map((version, index) => ({
  ...exactMonitorSummary,
  extension_id: profilePairId, version,
  scan_id: index ? "44444444-4444-4444-8444-444444444444" : "33333333-3333-4333-8333-333333333333",
  artifact_identity: { registry: "vs-marketplace", extension_id: profilePairId, version },
  artifact_sha256: String(index + 3).repeat(64),
  decision: "review", public_outcome: "review", required_providers_complete: true,
}));
const profilePairVersions = profilePairRows.map(row => ({ version: row.version, registry: "vs-marketplace", is_latest: row.version === "2.0.0" }));
// Local-only contradictory metadata: an otherwise completed public summary
// with partial coverage must remain inspectable but not indexable.
const partialId = "e2e.partial-seo-evidence";
const partialExtension = { ...exactMonitorExtension, id: partialId, name: "partial-seo-evidence", display_name: "Partial SEO Evidence Fixture", latest_version: "1.0.0" };
const partialSummary = { ...profilePairRows[0], extension_id: partialId, scan_id: "55555555-5555-4555-8555-555555555555", coverage_percent: 99,
  artifact_identity: { registry: "vs-marketplace", extension_id: partialId, version: "1.0.0" } };
const fixtureBody = JSON.stringify(fixture);
createServer((request, response) => {
  if (request.url === "/health") { response.writeHead(200); response.end("ready"); return; }
  // Only the local Playwright provider recognizes the synthetic report reader.
  if (request.method === "GET" && request.url === "/auth/v1/user" &&
      request.headers.authorization === "Bearer fixture-report-reader") {
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ id: "fixture-reader", email: "reader@example.test" }));
    return;
  }
  if (request.url === "/summary.json") {
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ inventory: { ...inventory, items: [...inventory.items, brokenSummary, openVsxSummary, exactMonitorSummary, ...profilePairRows, partialSummary] }, catalog: [...catalog, guest, brokenExtension, openVsxExtension, exactMonitorExtension, profilePairExtension, partialExtension].map(item => ({ ...item, latest_scan: null })), versionsByExtension: { [profilePairId]: profilePairVersions, [partialId]: [{ version: "1.0.0", is_latest: true }] } }));
    return;
  }
  if (request.method !== "GET" || request.url !== "/registry-snapshot.json") { response.writeHead(404); response.end(); return; }
  response.setHeader("Content-Type", "application/json");
  response.end(fixtureBody);
}).listen(8766, "127.0.0.1");
