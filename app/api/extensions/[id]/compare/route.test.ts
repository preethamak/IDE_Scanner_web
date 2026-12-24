import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("@/lib/requestScanEvidence", () => ({ requestScanEvidence: async () => mocks.read }));
vi.mock("@/lib/gateLookup", () => ({ formatGateResult: (_check: unknown, scan: { fixture_gate_fail?: boolean }) => ({ verdict: scan.fixture_gate_fail ? "fail" : "pass" }) }));
import { GET } from "./route";
const context = { params: Promise.resolve({ id: "publisher.extension" }) };
const request = () => new Request("https://example.test/compare?from=1.0.0&to=2.0.0");
const product = (version: string, files: string[] = []) => ({ scan: { id: `scan-${version}`, extension_id: "publisher.extension", version, artifact_sha256: (version === "1.0.0" ? "a" : "b").repeat(64), analysis_status: "complete", report_notice_availability: "available", assessment_current: true, report_notice: null, decision: "allow", coverage_percent: 100, scanner_build: "build", ruleset_version: "rules" }, files: files.map((path) => ({ path, sha256: "hash" })), findings: [], dependencies: [] });

describe("exact release comparison", () => {
  beforeEach(() => mocks.read.mockReset());
  it("compares authorized normalized evidence from both stores without legacy latest_scan_id rows", async () => {
    mocks.read.mockImplementation(async (_id, version) => product(version, version === "2.0.0" ? ["new.js"] : []));
    const response = await GET(request(), context);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toMatchObject({ comparable: true, to: { scan_id: "scan-2.0.0", coverage_percent: 100, assessment_state: "current" }, recommendation: "safe to recommend", changes: { files: { added: [{ path: "new.js" }] } } });
  });
  it.each(["corrected", "withdrawn", "under_review"])("returns exact historical evidence without approving a %s candidate", async state => {
    mocks.read.mockImplementation(async (_id, version) => {
      const result = product(version, version === "2.0.0" ? ["new.js"] : []);
      return version === "2.0.0" ? { ...result, scan: { ...result.scan, assessment_current: false, report_notice: {
        scan_id: result.scan.id, extension_id: result.scan.extension_id, version, artifact_sha256: result.scan.artifact_sha256, state, public_note: "Fixture public correction."
      } } } : result;
    });
    const response = await GET(request(), context);
    expect(await response.json()).toMatchObject({ comparable: true,
      to: { scan_id: "scan-2.0.0", artifact_sha256: "b".repeat(64), decision: "allow", assessment_state: state, assessment_current: false, report_notice: { state, public_note: "Fixture public correction." } },
      recommendation: "needs human review", changes: { outcome: { assessment_state: { from: "current", to: state, changed: true } }, files: { added: [{ path: "new.js" }] } }
    });
  });

  it("requires verified notice state and candidate gate while retaining exact scans", async () => {
    mocks.read.mockImplementation(async (_id, version) => {
      const result = product(version);
      return { ...result, scan: { ...result.scan, ...(version === "1.0.0" ? { report_notice_availability: "unavailable" } : { fixture_gate_fail: true }) } };
    });
    expect(await (await GET(request(), context)).json()).toMatchObject({ comparable: true, from: { assessment_state: "notice_unverified", assessment_current: null }, to: { assessment_state: "current" }, recommendation: "needs human review" });
  });

  it("keeps the completed side visible when the other release is missing", async () => {
    mocks.read.mockImplementation(async (_id, version) => version === "2.0.0" ? product(version) : null);
    expect(await (await GET(request(), context)).json()).toMatchObject({ comparable: false, missing: ["1.0.0"], to: { scan_id: "scan-2.0.0", decision: "allow", coverage_percent: 100 } });
  });
  it("pins a workspace decision to the requested immutable target scan", async () => {
    mocks.read.mockImplementation(async (_id, version, scanId) => ({ ...product(version), scan: { ...product(version).scan, id: scanId || `latest-${version}` } }));
    const response = await GET(new Request("https://example.test/compare?from=1.0.0&to=2.0.0&toScanId=decision-scan"), context);
    expect(mocks.read).toHaveBeenCalledWith("publisher.extension", "2.0.0", "decision-scan");
    expect(await response.json()).toMatchObject({ comparable: true, to: { scan_id: "decision-scan" } });
  });
  it("does not fall back to another scan if the requested immutable scan is unavailable", async () => {
    mocks.read.mockImplementation(async (_id, version, scanId) => scanId ? null : product(version));
    const response = await GET(new Request("https://example.test/compare?from=1.0.0&to=2.0.0&toScanId=unavailable"), context);
    expect(await response.json()).toMatchObject({ comparable: false, missing: ["2.0.0"], to: { findings: null, files: null } });
  });
  it("does not compare incomplete scans", async () => {
    mocks.read.mockResolvedValue({ scan: { id: "incomplete", analysis_status: "partial" } });
    expect(await (await GET(request(), context)).json()).toMatchObject({ comparable: false, missing: ["1.0.0", "2.0.0"] });
  });
  it("rejects identical releases before reading evidence", async () => {
    expect((await GET(new Request("https://example.test/compare?from=1&to=1"), context)).status).toBe(400);
    expect(mocks.read).not.toHaveBeenCalled();
  });
});
