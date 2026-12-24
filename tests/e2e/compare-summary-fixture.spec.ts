import { expect, test } from "@playwright/test";

test("signed-out attested compact reports preserve exact summaries but have no detailed release delta", async ({ request }) => {
  const response = await request.get("/api/extensions/e2e.summary-fixture/compare?from=1.0.0&to=2.0.0&fromScanId=e2e-summary-v1&toScanId=e2e-summary-v2");
  expect(response.ok()).toBe(true);
  const payload = await response.json();
  expect(payload).toMatchObject({ comparable: false,
    from: { scan_id: "e2e-summary-v1", detail_state: "summary_only", decision: "allow", findings: null, files: null },
    to: { scan_id: "e2e-summary-v2", detail_state: "summary_only", decision: "review", findings: null, files: null, dependencies: null },
    recommendation: "needs human review" });
  expect(payload).not.toHaveProperty("changes");
});
