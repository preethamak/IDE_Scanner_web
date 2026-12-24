import { describe, expect, it } from "vitest";
import { comparisonAvailability, comparisonEvidence, compareAssessmentRecommendation, compareScanEvidence, evidenceAttribution, summarizeAssessment, summarizeScan } from "@/lib/extensionComparison";

describe("immutable scan comparison", () => {
  const baseline = {
    scan: { decision: "allow", severity: "LOW", coverage_percent: 100, artifact_sha256: "a".repeat(64), scanner_build: "build-1", ruleset_version: "rules-1", capabilities: { network: true } },
    findings: [{ rule_id: "old-rule", severity: "LOW", summary: "Old finding" }],
    files: [{ path: "extension.js", sha256: "old", size_bytes: 10, kind: "file" }],
    dependencies: [{ name: "left-pad", version: "1.0.0", relationship: "runtime", advisories: [] }],
  };

  const currentScan = { id: "fixture-scan", extension_id: "publisher.extension", version: "2.0.0", analysis_status: "complete", artifact_sha256: "b".repeat(64), decision: "allow", report_notice_availability: "available", assessment_current: true, report_notice: null };
  const notice = { scan_id: currentScan.id, extension_id: currentScan.extension_id, version: currentScan.version, artifact_sha256: currentScan.artifact_sha256, public_note: "Synthetic notice.", revision: 1 };

  it.each(["corrected", "withdrawn", "under_review"])("keeps a %s historical Allow distinct from current recommendation", state => {
    const scan = { ...currentScan, assessment_current: false, report_notice: { ...notice, state, private_field: "fixture-not-public" } };
    const summary = summarizeScan("2.0.0", { ...baseline, scan });
    expect(summary).toMatchObject({ scan_id: currentScan.id, decision: "allow", artifact_sha256: currentScan.artifact_sha256, assessment_state: state, assessment_current: false, report_notice: { state, public_note: "Synthetic notice." } });
    expect(JSON.stringify(summary)).not.toContain("fixture-not-public");
    const from = { ...summarizeAssessment(currentScan), decision: "allow" };
    expect(compareAssessmentRecommendation(from, summary, true, "allow").recommendation).toBe("needs human review");
    expect(compareAssessmentRecommendation(summary, from, true, "allow").recommendation).toBe("needs human review");
  });

  it("withholds unrelated notice details and fails closed on missing, mismatched, or incomplete state", () => {
    expect(summarizeAssessment({ ...currentScan, report_notice_availability: "unavailable" })).toMatchObject({ assessment_state: "notice_unverified", assessment_current: null });
    expect(summarizeAssessment({ ...currentScan, report_notice: { ...notice, scan_id: "other-scan", state: "corrected", public_note: "unrelated note" } })).toMatchObject({ assessment_state: "notice_unverified", report_notice: null, report_notice_availability: "unavailable" });
    expect(summarizeAssessment({ ...currentScan, report_notice: undefined })).toMatchObject({ assessment_state: "notice_unverified" });
    expect(summarizeAssessment({ ...currentScan, analysis_status: "incomplete" })).toMatchObject({ assessment_state: "analysis_incomplete", assessment_current: false });
    expect(summarizeAssessment({ ...currentScan, artifact_sha256: "" })).toMatchObject({ assessment_state: "identity_unverified" });
  });

  it("requires current evidence on both sides and the exact candidate gate, with a current block remaining a block", () => {
    const current = { ...summarizeAssessment(currentScan), decision: "allow" };
    const resolved = { ...summarizeAssessment({ ...currentScan, report_notice: { ...notice, state: "resolved" } }), decision: "allow" };
    expect(resolved.assessment_state).toBe("notice_clear");
    expect(compareAssessmentRecommendation(current, resolved, true, "allow").recommendation).toBe("safe to recommend");
    expect(compareAssessmentRecommendation(current, resolved, true, null).recommendation).toBe("needs human review");
    expect(compareAssessmentRecommendation(current, { ...resolved, decision: "block" }, true, "block").recommendation).toBe("do not recommend");
    expect(compareAssessmentRecommendation(current, { ...resolved, decision: "review" }, true, null).recommendation).toBe("needs human review");
  });

  it("keeps summary-only and mismatched requested scans distinct from complete artifact evidence", () => {
    const scan = { ...currentScan, artifact_identity: { registry: "vs-marketplace", target_platform: "linux-x64", sha256: currentScan.artifact_sha256 } };
    const full = { scan, detail_state: "complete", findings: [], files: [{ path: "fixture.js", sha256: scan.artifact_sha256 }], dependencies: [] };
    const left = comparisonEvidence(full, scan.extension_id, scan.version, scan.id);
    const summary = comparisonEvidence({ ...full, detail_state: "summary_only", files: [] }, scan.extension_id, scan.version, scan.id);
    expect(comparisonAvailability(left, summary)).toMatchObject({ comparable: false, reason: expect.stringContaining("summary") });
    expect(summarizeScan(scan.version, summary)).toMatchObject({ scan_id: scan.id, detail_state: "summary_only", findings: null, files: null, dependencies: null, capabilities: null, decision: "allow" });
    const mismatch = comparisonEvidence(full, scan.extension_id, scan.version, "other-scan");
    expect(summarizeScan(scan.version, mismatch)).toMatchObject({ identity_state: "mismatch", findings: null, files: null });
    expect(mismatch.scan).toBeNull();
    const crossRegistry = comparisonEvidence({ ...full, scan: { ...scan, artifact_identity: { ...scan.artifact_identity, registry: "openvsx" } } }, scan.extension_id, scan.version);
    const crossPlatform = comparisonEvidence({ ...full, scan: { ...scan, artifact_identity: { ...scan.artifact_identity, target_platform: "darwin-arm64" } } }, scan.extension_id, scan.version);
    expect(comparisonAvailability(left, crossRegistry).comparable).toBe(false);
    expect(comparisonAvailability(left, crossPlatform).comparable).toBe(false);
  });

  it("reports added and removed evidence against exact scan ids", () => {
    const target = {
      scan: { decision: "review", severity: "HIGH", coverage_percent: 100, artifact_sha256: "b".repeat(64), scanner_build: "build-1", ruleset_version: "rules-1", capabilities: { network: true, shell: true } },
      findings: [{ rule_id: "new-rule", severity: "HIGH", summary: "New finding" }],
      files: [{ path: "extension.js", sha256: "new", size_bytes: 11, kind: "file" }, { path: "new.js", sha256: "added", size_bytes: 4, kind: "file" }],
      dependencies: [{ name: "axios", version: "1.0.0", relationship: "runtime", advisories: [{ id: "CVE" }] }],
    };
    const changes = compareScanEvidence(baseline, target);
    expect(changes.outcome.decision).toEqual({ from: "allow", to: "review", changed: true });
    expect(changes.capabilities.added).toEqual(["shell"]);
    expect(changes.findings.added).toEqual([expect.objectContaining({ rule_id: "new-rule" })]);
    expect(changes.findings.removed).toEqual([expect.objectContaining({ rule_id: "old-rule" })]);
    expect(changes.dependencies.added).toEqual([expect.objectContaining({ name: "axios", advisory_count: 1 })]);
    expect(changes.files.changed).toEqual([expect.objectContaining({ path: "extension.js", sha256: "new" })]);
  });

  it("withholds release attribution when scanner provenance differs", () => {
    const target = { ...baseline, scan: { ...baseline.scan, scanner_build: "build-2" } };
    expect(evidenceAttribution(baseline, target)).toMatchObject({ artifact_changes: true, evidence_changes: false, same_scanner_build: false });
    expect(summarizeScan("2.0.0", baseline)).toMatchObject({ version: "2.0.0", capabilities: 1, findings: 1 });
  });

  it.each([undefined, null, "", "   ", "unknown", " UNKNOWN ", "unavailable", "none", "n/a", "null", "undefined"])("never treats missing scanner provenance (%s) as a shared baseline", (missing) => {
    const unknown = { ...baseline, scan: { ...baseline.scan, scanner_build: missing, ruleset_version: missing } };
    expect(evidenceAttribution(unknown, unknown)).toMatchObject({ provenance_known: false, evidence_changes: false, same_scanner_build: false, same_ruleset: false });
    expect(evidenceAttribution(unknown, unknown).note).toContain("provenance is missing");
  });

  it("keeps unscanned evidence unavailable rather than displaying zero findings", () => {
    expect(summarizeScan("1.0.0", { scan: null, findings: [], files: [], dependencies: [] })).toMatchObject({ findings: null, files: null, dependencies: null, capabilities: null });
  });

  it("reports the full changed-file count when response rows are bounded", () => {
    const files = Array.from({ length: 205 }, (_, index) => ({ path: `file-${index}.js`, sha256: "old" }));
    const left = { ...baseline, files };
    const right = { ...baseline, files: files.map((file) => ({ ...file, sha256: "new" })) };
    const changes = compareScanEvidence(left, right);
    expect(changes.files.changed).toHaveLength(200);
    expect(changes.files.total_changed).toBe(205);
    expect(changes.files.total_added).toBe(0);
  });
});
