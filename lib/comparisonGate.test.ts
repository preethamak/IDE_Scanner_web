import { beforeEach, describe, expect, it, vi } from "vitest";
const lookup = vi.hoisted(() => vi.fn());
vi.mock("@/lib/gateLookup", async importOriginal => ({ ...(await importOriginal<typeof import("@/lib/gateLookup")>()), lookupGateVerdict: lookup }));
import { comparisonEvidence } from "@/lib/extensionComparison";
import { verifyComparisonCandidate } from "./comparisonGate";

const extension = "fixture.extension";
const product = (version: string, patch: Record<string, unknown> = {}) => {
  const sha = (version === "1.0.0" ? "a" : "b").repeat(64);
  return { detail_state: "complete", scan: {
    id: `scan-${version}`, extension_id: extension, version, artifact_sha256: sha,
    artifact_identity: { registry: "vs-marketplace", target_platform: "linux-x64", sha256: sha, verified: true },
    analysis_status: "complete", decision: "allow", coverage_percent: 100,
    analysis_coverage: { status: "complete", required_providers_complete: true },
    artifact_inventory: { file_count: 1, extension_relationship_inventory: { entries: [], resolution: [] } },
    report_notice_availability: "available", report_notice: null, assessment_current: true,
    ...patch,
  }, findings: [], files: [{ path: "fixture.js", sha256: sha }], dependencies: [] };
};
const pair = (patch: Record<string, unknown> = {}) => [
  comparisonEvidence(product("1.0.0"), extension, "1.0.0"),
  comparisonEvidence(product("2.0.0", patch), extension, "2.0.0"),
] as const;
const active = { scan_id: "scan-2.0.0", verdict: "pass", decision: "allow", checked: {
  extension_id: extension, version: "2.0.0", artifact_sha256: "b".repeat(64), registry: "vs-marketplace", target_platform: "linux-x64",
} };

describe("exact comparison candidate verification", () => {
  beforeEach(() => lookup.mockReset().mockResolvedValue(active));
  it("accepts only the exact current attested gate, with one bounded lookup", async () => {
    expect(await verifyComparisonCandidate(extension, "2.0.0", ...pair())).toBe("allow");
    expect(lookup).toHaveBeenCalledExactlyOnceWith({ extension, version: "2.0.0" }, false);
  });
  it.each([
    { coverage_percent: 70 },
    { artifact_identity: { registry: "vs-marketplace", target_platform: "linux-x64", sha256: "b".repeat(64), verified: false } },
    { artifact_identity: { registry: "openvsx", target_platform: "linux-x64", sha256: "b".repeat(64) } },
    { artifact_identity: { registry: "vs-marketplace", target_platform: "win32-x64", sha256: "b".repeat(64) } },
    { artifact_identity: { registry: "vs-marketplace", sha256: "b".repeat(64) } },
    { artifact_inventory: { file_count: 1 } },
  ])("does not promote weak or incompatible full evidence to a current gate: %j", async patch => {
    expect(await verifyComparisonCandidate(extension, "2.0.0", ...pair(patch))).toBeNull();
    expect(lookup).not.toHaveBeenCalled();
  });
  it.each([
    { scan_id: "other-scan" },
    { checked: { ...active.checked, artifact_sha256: "c".repeat(64) } },
    { checked: { ...active.checked, target_platform: "darwin-arm64" } },
    { checked: { ...active.checked, target_platform: undefined } },
    { verdict: "fail" },
  ])("requires canonical identity and verdict to match: %j", async patch => {
    lookup.mockResolvedValue({ ...active, ...patch });
    expect(await verifyComparisonCandidate(extension, "2.0.0", ...pair())).toBeNull();
    expect(lookup).toHaveBeenCalledOnce();
  });
  it("treats unavailable active attestation and summary-only evidence as history, not approval", async () => {
    lookup.mockRejectedValue(new Error("fixture unavailable"));
    expect(await verifyComparisonCandidate(extension, "2.0.0", ...pair())).toBeNull();
    lookup.mockClear();
    const summary = comparisonEvidence({ ...product("2.0.0"), detail_state: "summary_only", files: [] }, extension, "2.0.0");
    expect(await verifyComparisonCandidate(extension, "2.0.0", pair()[0], summary)).toBeNull();
    expect(lookup).not.toHaveBeenCalled();
  });
});
