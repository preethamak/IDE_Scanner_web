import { describe, expect, it } from "vitest";
import { prepareWorkspaceWatch, workspaceWatchReceipt } from "./workspaceWatchSelection";

const selected = { extension_id: "Publisher.Extension", version: "1.2.3", registry: "vs-marketplace" };
const digest = "a".repeat(64);
const scanId = "11111111-1111-4111-8111-111111111111";
const otherScanId = "22222222-2222-4222-8222-222222222222";

function evidence() {
  return {
    extension: { id: "publisher.extension", registry: "vs-marketplace" },
    scan: {
      id: scanId, extension_id: "publisher.extension", version: "1.2.3",
      artifact_sha256: digest, analysis_status: "complete", coverage_percent: 100,
      artifact_identity: {
        registry: "vs-marketplace", extension_id: "publisher.extension",
        version: "1.2.3", sha256: digest, original_registry_artifact: true,
      },
      analysis_coverage: { status: "complete", coverage_percent: 100, required_providers_complete: true },
      report_notice_availability: "available", assessment_current: true,
    },
  };
}

const pendingPayload = { extension_id: selected.extension_id, version: selected.version, registry: selected.registry };
const establishedReceipt = {
  extension_id: "publisher.extension", registry: "vs-marketplace", monitoring_state: "monitoring",
  baseline_scan_id: scanId, baseline_version: selected.version, baseline_artifact_sha256: digest,
};
const pendingReceipt = {
  extension_id: "publisher.extension", registry: "vs-marketplace", monitoring_state: "baseline_pending",
  requested_baseline_version: selected.version, baseline_scan_id: null, baseline_version: null, baseline_artifact_sha256: null,
};

describe("selected workspace release watch", () => {
  it("attaches only a complete, current, provider-bound exact release", () => {
    expect(prepareWorkspaceWatch(selected, evidence())).toEqual({
      payload: { ...pendingPayload, baseline_scan_id: scanId },
      baseline_artifact_sha256: digest,
    });
  });

  it.each([
    { ...selected, registry: undefined },
    { ...selected, registry: "openvsx" },
    { ...selected, version: "latest" },
    { ...selected, extension_id: "bare-id" },
  ])("does not infer a registry or release (%o)", selection => {
    expect(() => prepareWorkspaceWatch(selection)).toThrow("Choose a concrete VS Marketplace release");
  });

  it("makes metadata-only watches explicit when there is no matching evidence", () => {
    for (const product of [undefined, {}, { scan: { id: scanId } }, null]) {
      expect(prepareWorkspaceWatch(selected, product)).toEqual({ payload: pendingPayload });
    }
  });

  it.each([
    ["a colliding Open VSX result", { artifact_identity: { registry: "openvsx" } }],
    ["the latest different version", { version: "2.0.0" }],
    ["a different extension", { extension_id: "other.extension" }],
    ["an unknown source", { artifact_identity: { registry: undefined } }],
    ["missing original registry attestation", { artifact_identity: { original_registry_artifact: undefined } }],
    ["missing exact artifact extension", { artifact_identity: { extension_id: undefined } }],
    ["missing exact artifact version", { artifact_identity: { version: undefined } }],
    ["missing exact artifact digest", { artifact_identity: { sha256: undefined } }],
    ["contradictory artifact extension", { artifact_identity: { registry: "vs-marketplace", extension_id: "other.extension" } }],
    ["contradictory artifact version", { artifact_identity: { registry: "vs-marketplace", version: "2.0.0" } }],
    ["contradictory artifact digest", { artifact_identity: { registry: "vs-marketplace", sha256: "b".repeat(64) } }],
    ["unverified artifact", { artifact_identity: { registry: "vs-marketplace", verified: false } }],
    ["non-registry artifact", { artifact_identity: { registry: "vs-marketplace", original_registry_artifact: false } }],
    ["failed package integrity", { artifact_identity: { registry: "vs-marketplace", signature: { package_integrity: { matched: false } } } }],
    ["incomplete coverage", { coverage_percent: 75 }],
    ["empty discovered files", { analysis_coverage: { discovered_files: 0, required_providers_complete: true } }],
    ["contradictory coverage", { analysis_coverage: { coverage_percent: 80, required_providers_complete: true } }],
    ["incomplete providers", { analysis_coverage: { required_providers_complete: false } }],
    ["missing provider completion", { analysis_coverage: {} }],
    ["corrected assessment", { assessment_current: false }],
    ["unavailable notice", { report_notice_availability: "unavailable" }],
    ["invalid digest", { artifact_sha256: "missing" }],
    ["invalid scan ID", { id: "not-a-scan" }],
  ] as const)("never substitutes %s as an analysis baseline", (_description, patch) => {
    const product = evidence();
    const scan = { ...product.scan, ...patch, ...("artifact_identity" in patch
      ? { artifact_identity: { ...product.scan.artifact_identity, ...patch.artifact_identity } } : {}) };
    expect(prepareWorkspaceWatch(selected, { ...product, scan })).toEqual({ payload: pendingPayload });
  });

  it("does not treat registry-only historical metadata or a generic positive flag as direct evidence", () => {
    const product = evidence();
    const scan = { ...product.scan, artifact_identity: { registry: "vs-marketplace", verified: true } };
    expect(prepareWorkspaceWatch(selected, { ...product, scan })).toEqual({ payload: pendingPayload });
    // The native scanner does not set generic identity.verified on a successful
    // direct acquisition; a full identity and original_registry_artifact:true suffice.
    expect(prepareWorkspaceWatch(selected, product).payload.baseline_scan_id).toBe(scanId);
  });

  it("does not trust a conflicting catalog identity even with a matching scan object", () => {
    expect(prepareWorkspaceWatch(selected, { ...evidence(), extension: { id: selected.extension_id, registry: "openvsx" } })).toEqual({ payload: pendingPayload });
  });

  it("confirms a baseline receipt only for the exact requested scan and source", () => {
    const watch = prepareWorkspaceWatch(selected, evidence());
    expect(workspaceWatchReceipt(establishedReceipt, watch)).toBe("established");
    for (const patch of [
      { extension_id: "other.extension" }, { registry: "openvsx" }, { registry: undefined },
      { baseline_scan_id: otherScanId }, { baseline_version: "2.0.0" },
      { baseline_artifact_sha256: "b".repeat(64) }, { baseline_artifact_sha256: undefined },
      { monitoring_state: "baseline_pending" }, { monitoring_state: undefined },
    ]) {
      expect(workspaceWatchReceipt({ ...establishedReceipt, ...patch }, watch)).toBe("unverified");
    }
    expect(workspaceWatchReceipt(pendingReceipt, watch)).toBe("unverified");
  });

  it("distinguishes a confirmed metadata watch from retained analysis and unknown receipt", () => {
    const watch = prepareWorkspaceWatch(selected);
    expect(workspaceWatchReceipt(pendingReceipt, watch)).toBe("pending");
    expect(workspaceWatchReceipt(establishedReceipt, watch)).toBe("existing");
    expect(workspaceWatchReceipt({ ...pendingReceipt, requested_baseline_version: "2.0.0" }, watch)).toBe("unverified");
    expect(workspaceWatchReceipt({ ...pendingReceipt, baseline_scan_id: scanId }, watch)).toBe("unverified");
    expect(workspaceWatchReceipt({ ...pendingReceipt, baseline_artifact_sha256: digest }, watch)).toBe("unverified");
    expect(workspaceWatchReceipt({ ...pendingReceipt, registry: undefined }, watch)).toBe("unverified");
    expect(workspaceWatchReceipt({}, watch)).toBe("unverified");
  });

  it("does not infer source or selected version from legacy Supabase receipt omissions", () => {
    const legacyPending = {
      extension_id: selected.extension_id, monitoring_state: "baseline_pending",
      baseline_scan_id: null, baseline_version: null, baseline_artifact_sha256: null,
    };
    expect(workspaceWatchReceipt(legacyPending, prepareWorkspaceWatch(selected))).toBe("unverified");
    expect(workspaceWatchReceipt({ ...legacyPending, registry: "vs-marketplace" }, prepareWorkspaceWatch(selected))).toBe("unverified");
    const legacyBaseline = {
      extension_id: selected.extension_id, monitoring_state: "monitoring",
      baseline_scan_id: scanId, baseline_version: selected.version, baseline_artifact_sha256: digest,
    };
    expect(workspaceWatchReceipt(legacyBaseline, prepareWorkspaceWatch(selected, evidence()))).toBe("unverified");
    expect(workspaceWatchReceipt(legacyBaseline, prepareWorkspaceWatch(selected))).toBe("unverified");
  });
});
