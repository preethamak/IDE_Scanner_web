import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("@/lib/requestScanEvidence", () => ({ requestScanEvidence: async () => mocks.read }));
vi.mock("@/lib/gateLookup", () => ({ formatGateResult: (_check: unknown, scan: { decision?: string; fixture_gate_fail?: boolean }) => ({ decision: scan.decision, verdict: scan.fixture_gate_fail ? "fail" : "pass" }), lookupGateVerdict: async (check: { extension: string; version: string }) => ({ verdict: "pass", decision: "allow", scan_id: `scan-${check.version}`, checked: { extension_id: check.extension, version: check.version, artifact_sha256: (check.version === "1.0.0" ? "a" : "b").repeat(64), registry: "vs-marketplace", target_platform: "linux-x64" } }) }));
import { GET } from "./route";
const context = { params: Promise.resolve({ id: "publisher.extension" }) };
const request = () => new Request("https://example.test/compare?from=1.0.0&to=2.0.0");
const product = (version: string, files: string[] = []) => {
  const sha = (version === "1.0.0" ? "a" : "b").repeat(64);
  return { detail_state: "complete", scan: { id: `scan-${version}`, extension_id: "publisher.extension", version, artifact_sha256: sha,
    artifact_identity: { registry: "vs-marketplace", target_platform: "linux-x64", sha256: sha, verified: true },
    analysis_status: "complete", report_notice_availability: "available", assessment_current: true, report_notice: null, decision: "allow", coverage_percent: 100,
    analysis_coverage: { required_providers_complete: true }, scanner_build: "build", ruleset_version: "rules" },
    files: ["existing.js", ...files].map(path => ({ path, sha256: "hash" })), findings: [], dependencies: [] };
};

describe("exact release comparison", () => {
  beforeEach(() => mocks.read.mockReset());
  it("compares authorized normalized evidence from both stores without legacy latest_scan_id rows", async () => {
    mocks.read.mockImplementation(async (_id, version) => product(version, version === "2.0.0" ? ["new.js"] : []));
    const response = await GET(request(), context);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toMatchObject({ comparable: true, to: { scan_id: "scan-2.0.0", coverage_percent: 100, assessment_state: "notice_clear" }, recommendation: "safe to recommend", changes: { files: { added: [{ path: "new.js" }] } } });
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
      recommendation: "needs human review", changes: { outcome: { assessment_state: { from: "notice_clear", to: state, changed: true } }, files: { added: [{ path: "new.js" }] } }
    });
  });

  it("requires verified notice state and candidate gate while retaining exact scans", async () => {
    mocks.read.mockImplementation(async (_id, version) => {
      const result = product(version);
      return { ...result, scan: { ...result.scan, ...(version === "1.0.0" ? { report_notice_availability: "unavailable" } : { fixture_gate_fail: true }) } };
    });
    expect(await (await GET(request(), context)).json()).toMatchObject({ comparable: true, from: { assessment_state: "notice_unverified", assessment_current: null }, to: { assessment_state: "notice_clear" }, recommendation: "needs human review" });
  });

  it("preserves exact summary-only scan identity but never invents missing detailed deltas", async () => {
    mocks.read.mockImplementation(async (_id, version) => version === "1.0.0" ? product(version) : { ...product(version), detail_state: "summary_only", findings: [], files: [], dependencies: [] });
    const result = await (await GET(request(), context)).json();
    expect(result).toMatchObject({ comparable: false, from: { scan_id: "scan-1.0.0", detail_state: "complete" }, to: { scan_id: "scan-2.0.0", detail_state: "summary_only", decision: "allow", findings: null, files: null, dependencies: null }, recommendation: "needs human review" });
    expect(result).not.toHaveProperty("changes");
  });

  it.each([
    { registry: "openvsx", target_platform: "linux-x64" },
    { registry: "vs-marketplace", target_platform: "win32-x64" },
    { registry: "vs-marketplace", target_platform: undefined },
  ])("withholds release deltas when candidate registry/platform is not the same: %j", async identity => {
    mocks.read.mockImplementation(async (_id, version) => {
      const result = product(version);
      return version === "2.0.0" ? { ...result, scan: { ...result.scan, artifact_identity: { ...result.scan.artifact_identity, ...identity } } } : result;
    });
    const result = await (await GET(request(), context)).json();
    expect(result).toMatchObject({ comparable: false, recommendation: "needs human review" });
    expect(result).not.toHaveProperty("changes");
    expect(result.to.scan_id).toBe("scan-2.0.0");
  });

  it("never exposes a scan that does not match its requested identity", async () => {
    mocks.read.mockImplementation(async (_id, version) => product(version));
    const result = await (await GET(new Request("https://example.test/compare?from=1.0.0&to=2.0.0&toScanId=wrong-requested-id"), context)).json();
    expect(result).toMatchObject({ comparable: false, to: { identity_state: "mismatch", findings: null, files: null }, recommendation: "needs human review" });
    expect(result.to).not.toHaveProperty("scan_id");
    expect(JSON.stringify(result)).not.toContain("scan-2.0.0");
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
