import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { getPublicMetrics, type PublicMetrics } from "@/lib/publicMetrics";
import TrustProof from "./TrustProof";

vi.mock("@/lib/publicMetrics", () => ({ getPublicMetrics: vi.fn() }));

const metrics: PublicMetrics = {
  as_of: null, indexed_extensions: null, exact_releases_indexed: null,
  exact_releases_analyzed: null, analyzer_complete_reports: null,
  known_bad_artifacts: null, block_decisions: null, high_risk_reviews: null,
  freshness: {}, time_to_analysis: { sample_size: 0, median_minutes: null, p95_minutes: null, status: "not_measured" },
  definitions: {},
};

it("keeps the preview evidence date when registry aggregates are unavailable", async () => {
  vi.mocked(getPublicMetrics).mockResolvedValue(metrics);
  const html = renderToStaticMarkup(await TrustProof({ lastScan: "2026-09-30T12:00:00Z" }));
  expect(html).toContain("Registry data unavailable");
  expect(html).toContain('datetime="2026-09-30"');
  expect(html).toContain("Snapshot date is not scan freshness");
  expect(html).toContain('href="/status"');
});

it("does not hide same-day evidence or substitute the snapshot date for missing evidence", async () => {
  vi.mocked(getPublicMetrics).mockResolvedValue({ ...metrics, as_of: "2026-12-31T12:00:00Z" });
  const sameDay = renderToStaticMarkup(await TrustProof({ lastScan: "2026-12-31T01:00:00Z" }));
  expect(sameDay).toContain("Preview scan date");
  expect(sameDay).toContain('datetime="2026-12-31"');
  for (const value of [null, "invalid"]) {
    const unavailable = renderToStaticMarkup(await TrustProof({ lastScan: value }));
    expect(unavailable).toContain("Preview scan date unavailable");
    expect(unavailable).not.toContain("<time");
  }
});
