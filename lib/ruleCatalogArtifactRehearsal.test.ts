import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { catalogFromCloudflareReleaseMember } from "./rules";
import { beginRuleCatalogRehearsal, verifyRuleCatalogRehearsal, MAX_RULE_CATALOG_ARTIFACT_BYTES, MAX_HYDRATED_REPORT_BYTES, MAX_HYDRATED_BATCH_BYTES } from "./ruleCatalogArtifactRehearsal";

import { readCurrentRuleCatalogRehearsal, proposeRuleCatalogRetirement, matchesRetiredRuleCatalogReadback } from "./ruleCatalogLifecycleRehearsal";

const build = "a".repeat(40);
const policy = "policy-1";
const ruleset = "rules-1";
const artifact = "d".repeat(64);
const now = Date.parse("2026-12-31T22:00:00.000Z");
const stamp = new Date(now).toISOString();
const cutoff = "2026-12-31T20:00:00.000Z";
const encode = (value: unknown) => Buffer.from(JSON.stringify(value));
const hash = (value: Uint8Array | string) => createHash("sha256").update(value).digest("hex");

function syntheticGate() {
  // Synthetic positive fixture of the existing complete accuracy-gate
  // contract. The real validator runs; no gate success is mocked.
  return {
    schema_version: "1.0", corpus_id: "fixture-corpus", corpus_version: "fixture-v1",
    report_identity: { scanner_build: build, policy_version: policy, ruleset_version: ruleset },
    gate: { passed: true, checks: { required_pass_rate: true, safe_block_rate: true, safe_review_rate: true, malicious_allow_rate: true, incomplete_required: true } },
    summary: { required_artifacts: 8, required_passed: 8, required_failed: 0, incomplete_required: 0, required_pass_rate: 1,
      safe_evaluated: 2, safe_block_rate: 0, safe_review_rate: 0, malicious_evaluated: 4, malicious_allow_rate: 0 },
    holdout: {
      status: "fresh-labeled", complete: true, artifact_count: 10, safe_evaluated: 5, malicious_evaluated: 5,
      required_pass_rate: 1, safe_block_rate: 0, safe_review_rate: 0, malicious_allow_rate: 0, malicious_detection_rate: 1,
      dynamic_required: 5, dynamic_not_applicable: 5,
      rule_matrix: { "filesystem-access": { fired_on_known_safe: 5, fired_on_known_malicious: 0 } },
      rule_noise: { schema_version: "guardrails.report-audit.v1", source_scan_id: "fixture-holdout", scanner_build: build, audit_sha256: "d".repeat(64),
        labeled_extensions: 10, label_counts: { known_safe: 5, known_malicious: 5 }, false_positive_review_count: 0, false_positive_block_count: 0,
        false_negative_malware_count: 0, safe_review_rate: 0, rules_with_known_safe_actionable: [], rules_with_known_safe_blocks: [] },
      label_counts: { known_safe: 5, known_malicious: 5 },
      provenance: { source_sha256: "a".repeat(64), advisory_snapshot_sha256: "b".repeat(64), advisory_snapshot_version: "fixture",
        malicious_artifacts_with_exact_advisories: 5 },
      scanner_build: build, policy_version: policy, ruleset_version: ruleset,
      runtime_evidence: { required: true, runtime_enabled: true, profile: "deep", external_syscall_trace: true },
      behavior_only: {
        status: "behavior-only", complete: true, scanner_build: build, policy_version: policy, ruleset_version: ruleset,
        safe_evaluated: 5, malicious_evaluated: 5, required_pass_rate: 1, safe_block_rate: 0, safe_review_rate: 0,
        malicious_allow_rate: 0, malicious_detection_rate: 1, dynamic_required: 5, dynamic_not_applicable: 5,
        rule_matrix: { "remote-credential-broker": { fired_on_known_safe: 0, fired_on_known_malicious: 5 } },
        runtime_evidence: { required: true, runtime_enabled: true, profile: "deep", external_syscall_trace: true },
        advisory_snapshot: { status: "completed", entry_count: 0, sha256: "c".repeat(64) },
      },
    },
  };
}

function member(index: number) {
  const id = String(index).padStart(5, "0");
  return {
    scan_id: "fixture-scan-" + id, extension_id: "fixture.extension-" + id, version: "1.0.0", artifact_hash: artifact,
    decision: "allow", severity: "LOW", score_schema_version: "2", policy_version: policy, ruleset_version: ruleset,
    runtime_contract: {
      profile: "deep", analysis_status: "complete", coverage_status: "complete", required: false,
      provider_status: "not-applicable", execution: "policy-gated", runtime_policy: "capability-gated-v1",
      executed: false, runtime_run_status: "", external_syscall_trace: false, external_syscall_trace_available: true,
    },
  };
}

function reportFor(index: number, ruleTitle = "Alpha rule") {
  const item = member(index);
  return {
    metadata: {
      schema_version: "2.3", profile: "deep", scanner_version: "engine-1", scanner_build: build,
      policy_version: policy, ruleset_version: ruleset,
      intelligence_snapshot: {
        dynamic_sandbox: { status: "executed", execution: "controlled-bubblewrap", runtime_policy: "capability-gated-v1",
          executed: true, external_syscall_trace: false, external_syscall_trace_available: true },
        extension_advisories: { status: "completed", snapshot_version: "fixture.1", sha256: "e".repeat(64) },
        registry: { sha256: "c".repeat(64), payload: { findings: [], errors: [] } },
      },
    },
    extensions: { [item.extension_id]: {
      score_schema_version: "2", analysis_status: "complete", decision: "allow", severity: "LOW",
      extension_id: item.extension_id, version: item.version, artifact_identity: { extension_id: item.extension_id, version: item.version, sha256: artifact },
      analysis_coverage: { status: "complete", executable_file_coverage_percent: 100, required_providers_complete: true,
        providers: {
          dynamic_sandbox: { required: false, status: "not-applicable", execution: "policy-gated", policy: "capability-gated-v1", executed: false, external_syscall_trace: false },
          extension_advisories: { required: true, status: "completed", snapshot_version: "fixture.1", sha256: "e".repeat(64) },
        },
      },
      // A synthetic body field that must not appear in a public rule catalog.
      synthetic_report_only_field: "not-catalog-data",
    } },
    rules: { policy_version: policy, ruleset_version: ruleset, rules: [
      { rule_id: "z-rule", title: "Zed rule", engine: "AST" },
      { rule_id: "a-rule", title: ruleTitle, recommendation: "Review evidence." },
    ] },
  };
}

function rowFor(index: number, report: unknown = reportFor(index)) {
  const item = member(index);
  return {
    scan_id: item.scan_id, extension_id: item.extension_id, version: item.version, artifact_sha256: artifact,
    job_status: "complete", scan_purpose: "public_intelligence", expected_scanner_build: build,
    job_extension_id: item.extension_id, job_version: item.version, report_json: JSON.stringify(report), created_at: stamp,
  };
}

function inputFor(count: number, freshSince: string | null = null) {
  const gate = syntheticGate();
  const accuracyGateBytes = encode(gate);
  const manifest = {
    scanner_build: build, policy_version: policy, ruleset_version: ruleset, score_schema_version: "2",
    ...(freshSince ? { fresh_since: freshSince } : {}),
    accuracy_gate_sha256: hash(accuracyGateBytes),
    accuracy_gate: { corpus_id: gate.corpus_id, corpus_version: gate.corpus_version, scanner_build: build },
    extensions: Array.from({ length: count }, (_, i) => member(i)),
  };
  const makeInput = () => ({ releaseId: "fixture-release", manifestBytes: encode(manifest), accuracyGateBytes,
    expectedFreshSince: freshSince, nowMs: now });
  return { gate, manifest, accuracyGateBytes, makeInput };
}
type Sealed = ReturnType<ReturnType<typeof beginRuleCatalogRehearsal>["finish"]>;
// The active fields are a hypothetical trusted row in this offline fixture,
// not a successful deployment. The producer itself cannot assert activation.
const activeRow = (sealed: Sealed) => ({ ...sealed.proposedPointer, active: 1,
  report_count_at_activation: sealed.proposedPointer.expected_reports, activated_at: stamp });
function seal(count = 1) {
  const builder = beginRuleCatalogRehearsal(inputFor(count).makeInput());
  for (let offset = 0; offset < count; offset += 16) {
    builder.appendHydratedRows(Array.from({ length: Math.min(16, count - offset) }, (_, i) => rowFor(offset + i)));
  }
  return builder.finish();
}

describe("offline immutable rule catalog producer and reader", () => {
  it("binds the exact manifest/gate and every validated hydrated payload to one shared normalized catalog", () => {
    const input = inputFor(2).makeInput();
    const row0 = rowFor(0);
    const reverse = reportFor(1);
    reverse.rules.rules.reverse(); // Same shared normalized catalog.
    const row1 = rowFor(1, reverse);
    const builder = beginRuleCatalogRehearsal(input);
    builder.appendHydratedRows([row1, row0]);
    const sealed = builder.finish();
    const pointer = sealed.proposedPointer;
    expect(pointer).toMatchObject({
      id: input.releaseId,
      expected_reports: 2,
      validation_manifest_sha256: hash(input.manifestBytes),
      accuracy_gate_sha256: hash(input.accuracyGateBytes),
      rules_artifact_sha256: hash(sealed.bytes),
      membership_sha256: hash(JSON.stringify([0, 1].map(index => {
        const item = member(index);
        return [item.scan_id, item.extension_id, item.version, item.artifact_hash];
      }))),
      hydrated_payloads_sha256: hash(JSON.stringify([row0, row1].map(row => [row.scan_id, hash(row.report_json)]))),
    });
    expect(pointer).not.toHaveProperty("active");
    const expected = catalogFromCloudflareReleaseMember(reportFor(0), row0, { policyVersion: policy, rulesetVersion: ruleset });
    expect(expected).not.toBeNull();
    expect(pointer.catalog_sha256).toBe(hash(JSON.stringify(expected)));
    expect(verifyRuleCatalogRehearsal(sealed.bytes, activeRow(sealed))).toEqual({
      policyVersion: policy, rulesetVersion: ruleset, scoreSchemaVersion: "2", scannerBuild: build, rules: expected,
    });
    const body = Buffer.from(sealed.bytes).toString();
    expect(body).not.toContain("not-catalog-data");
    expect(body).not.toContain("fixture-scan-00000");
    expect(body).not.toContain("artifact_identity");
    expect(() => builder.finish()).toThrow();
    expect(() => builder.appendHydratedRows([row0])).toThrow();
  });

  it("makes membership/payload commitments independent of bounded batch arrival order", () => {
    const fixture = inputFor(18);
    const forward = beginRuleCatalogRehearsal(fixture.makeInput());
    const reverse = beginRuleCatalogRehearsal(fixture.makeInput());
    const rows = Array.from({ length: 18 }, (_, i) => rowFor(i));
    forward.appendHydratedRows(rows.slice(0, 16)); forward.appendHydratedRows(rows.slice(16));
    reverse.appendHydratedRows(rows.slice(16).reverse()); reverse.appendHydratedRows(rows.slice(0, 16).reverse());
    expect(forward.finish()).toEqual(reverse.finish());
  });

  it("commits to exact validated report bytes, not merely identical fields or artifact SHA", () => {
    const input = inputFor(1).makeInput();
    const first = beginRuleCatalogRehearsal(input);
    const second = beginRuleCatalogRehearsal(input);
    const row = rowFor(0);
    first.appendHydratedRows([row]);
    second.appendHydratedRows([{ ...row, report_json: JSON.stringify(JSON.parse(row.report_json), null, 2) }]);
    const a = first.finish(), b = second.finish();
    expect(a.proposedPointer.catalog_sha256).toBe(b.proposedPointer.catalog_sha256);
    expect(a.proposedPointer.membership_sha256).toBe(b.proposedPointer.membership_sha256);
    expect(a.proposedPointer.hydrated_payloads_sha256).not.toBe(b.proposedPointer.hydrated_payloads_sha256);
    expect(verifyRuleCatalogRehearsal(b.bytes, activeRow(a))).toBeNull();
  });

  it("has bounded artifact size and no report reads in verifier even for 10k synthetic members", () => {
    const sealed = seal(10_000);
    expect(sealed.proposedPointer.expected_reports).toBe(10_000);
    // Only two normalized rule rows and fixed-size hashes; no expanded membership.
    expect(sealed.bytes.byteLength).toBeLessThan(4_096);
    const catalog = verifyRuleCatalogRehearsal(sealed.bytes, activeRow(sealed));
    expect(catalog?.rules.map(rule => rule.id)).toEqual(["a-rule", "z-rule"]);
  });

  it("rejects tampered gate bytes, and a rehashed gate that does not pass the actual validator", () => {
    const fixture = inputFor(1);
    expect(() => beginRuleCatalogRehearsal({ ...fixture.makeInput(), accuracyGateBytes: Buffer.from(JSON.stringify(fixture.gate, null, 2)) })).toThrow(/accuracy-gate bytes/);
    fixture.gate.gate.passed = false;
    const failed = encode(fixture.gate);
    fixture.manifest.accuracy_gate_sha256 = hash(failed);
    expect(() => beginRuleCatalogRehearsal({ ...fixture.makeInput(), accuracyGateBytes: failed })).toThrow(/Accuracy gate rejected/);
  });

  it("rejects a gate from another build or a manifest whose summary does not identify the same gate", () => {
    const fixture = inputFor(1);
    fixture.manifest.scanner_build = "b".repeat(40);
    expect(() => beginRuleCatalogRehearsal(fixture.makeInput())).toThrow(/Accuracy gate rejected/);
    fixture.manifest.scanner_build = build;
    fixture.manifest.accuracy_gate.corpus_version = "other";
    expect(() => beginRuleCatalogRehearsal(fixture.makeInput())).toThrow(/accuracy-gate bytes/);
  });

  it("reuses manifest duplicate/member integrity validation without accepting a truncated cohort", () => {
    const fixture = inputFor(2);
    fixture.manifest.extensions[1] = fixture.manifest.extensions[0];
    expect(() => beginRuleCatalogRehearsal(fixture.makeInput())).toThrow(/duplicate/);
    const builder = beginRuleCatalogRehearsal(inputFor(2).makeInput());
    builder.appendHydratedRows([rowFor(0)]);
    expect(() => builder.finish()).toThrow(/incomplete/);
    expect(() => builder.appendHydratedRows([rowFor(1)])).toThrow(/no longer open/);
  });

  it.each(["unexpected", "duplicate", "large"])("rejects and poisons a %s hydrated batch", name => {
    const builder = beginRuleCatalogRehearsal(inputFor(18).makeInput());
    const batch = name === "unexpected" ? [rowFor(99)] : name === "duplicate" ? [rowFor(0), rowFor(0)]
      : Array.from({ length: 17 }, (_, i) => rowFor(i));
    expect(() => builder.appendHydratedRows(batch)).toThrow();
    expect(() => builder.finish()).toThrow(/no longer open/);
  });

  it("checks individual UTF-8 byte length before attempting to parse hydrated JSON", () => {
    const builder = beginRuleCatalogRehearsal(inputFor(1).makeInput());
    // Repeated multibyte text uses fewer JS characters than UTF-8 bytes.
    const oversized = "é".repeat(MAX_HYDRATED_REPORT_BYTES / 2 + 1);
    expect(() => builder.appendHydratedRows([{ ...rowFor(0), report_json: oversized }])).toThrow(/decoded callback byte bound/);
    expect(() => builder.finish()).toThrow(/no longer open/);
  });

  it("checks aggregate batch bytes before parsing any individually bounded report", () => {
    const builder = beginRuleCatalogRehearsal(inputFor(16).makeInput());
    // Reuse one ~4 MiB synthetic string rather than allocating 64 MiB of
    // distinct payloads. Each row is below the individual decoded bound.
    const repeated = "x".repeat(MAX_HYDRATED_BATCH_BYTES / 16 + 1);
    const bounded = Array.from({ length: 16 }, (_, i) => ({ ...rowFor(i), report_json: repeated }));
    expect(() => builder.appendHydratedRows(bounded)).toThrow(/aggregate byte bound/);
    expect(() => builder.finish()).toThrow(/no longer open/);
  });

  it("rejects a scan repeated across otherwise valid batches", () => {
    const builder = beginRuleCatalogRehearsal(inputFor(2).makeInput());
    builder.appendHydratedRows([rowFor(0)]);
    expect(() => builder.appendHydratedRows([rowFor(0)])).toThrow(/duplicate/);
  });

  it.each([
    { job_status: "running" }, { scan_purpose: "user_request" }, { expected_scanner_build: "b".repeat(40) },
    { artifact_sha256: "f".repeat(64) }, { version: "9.9.9" }, { report_json: "{\"format\":\"abscissa-scan-archive-v1\"}" },
  ])("does not seal ineligible or unhydrated row evidence: %j", change => {
    const builder = beginRuleCatalogRehearsal(inputFor(1).makeInput());
    expect(() => builder.appendHydratedRows([{ ...rowFor(0), ...change }])).toThrow();
    expect(() => builder.finish()).toThrow();
  });

  it("rejects a manifest runtime receipt that differs from the real revalidated report", () => {
    const fixture = inputFor(1);
    fixture.manifest.extensions[0].runtime_contract.required = true;
    const builder = beginRuleCatalogRehearsal(fixture.makeInput());
    expect(() => builder.appendHydratedRows([rowFor(0)])).toThrow(/runtime receipt/);
  });

  it("rejects same-build policy drift and a divergent catalog in the final batch", () => {
    const altered = reportFor(0); altered.metadata.policy_version = "other-policy";
    const builder = beginRuleCatalogRehearsal(inputFor(1).makeInput());
    expect(() => builder.appendHydratedRows([rowFor(0, altered)])).toThrow(/release identity/);
    const later = beginRuleCatalogRehearsal(inputFor(17).makeInput());
    later.appendHydratedRows(Array.from({ length: 16 }, (_, i) => rowFor(i)));
    expect(() => later.appendHydratedRows([rowFor(16, reportFor(16, "Different rule"))])).toThrow(/agree/);
    expect(() => later.finish()).toThrow();
  });

  it("rejects incomplete coverage and a duplicate normalized rule ID", () => {
    const incomplete = reportFor(0);
    incomplete.extensions[member(0).extension_id].analysis_coverage.required_providers_complete = false;
    const first = beginRuleCatalogRehearsal(inputFor(1).makeInput());
    expect(() => first.appendHydratedRows([rowFor(0, incomplete)])).toThrow();
    const duplicate = reportFor(0); duplicate.rules.rules[1].rule_id = duplicate.rules.rules[0].rule_id;
    const second = beginRuleCatalogRehearsal(inputFor(1).makeInput());
    expect(() => second.appendHydratedRows([rowFor(0, duplicate)])).toThrow(/normalized rule catalog/);
  });

  it("preserves original freshness cutoff without implying current freshness", () => {
    const fixture = inputFor(1, cutoff);
    const builder = beginRuleCatalogRehearsal(fixture.makeInput());
    builder.appendHydratedRows([rowFor(0)]);
    const sealed = builder.finish();
    expect(sealed.proposedPointer.manifest_fresh_since).toBe(cutoff);
    expect(verifyRuleCatalogRehearsal(sealed.bytes, activeRow(sealed))).not.toBeNull();
    expect(() => beginRuleCatalogRehearsal({ ...fixture.makeInput(), expectedFreshSince: null })).toThrow(/cutoff mismatch/);
    const stale = beginRuleCatalogRehearsal(fixture.makeInput());
    expect(() => stale.appendHydratedRows([{ ...rowFor(0), created_at: "2026-12-30T00:00:00.000Z" }])).toThrow(/cutoff/);
  });

  it("rejects a rule catalog above the single-artifact byte limit before proposing a pointer", () => {
    const oversized = reportFor(0);
    oversized.rules.rules[1].title = "x".repeat(MAX_RULE_CATALOG_ARTIFACT_BYTES + 1);
    const builder = beginRuleCatalogRehearsal(inputFor(1).makeInput());
    builder.appendHydratedRows([rowFor(0, oversized)]);
    expect(() => builder.finish()).toThrow(/single-artifact bound/);
  });

  it("requires independently trusted active metadata, not the artifact or proposal alone", () => {
    const sealed = seal();
    expect(verifyRuleCatalogRehearsal(sealed.bytes, null)).toBeNull();
    expect(verifyRuleCatalogRehearsal(sealed.bytes, sealed.proposedPointer)).toBeNull();
    expect(verifyRuleCatalogRehearsal(sealed.bytes, { ...activeRow(sealed), rules_artifact_sha256: undefined })).toBeNull();
    expect(verifyRuleCatalogRehearsal(sealed.bytes, { rules_artifact_sha256: hash(sealed.bytes) })).toBeNull();
  });

  it.each([
    { active: 0 }, { active: "1" }, { id: "different-release" }, { scanner_build: "b".repeat(40) },
    { policy_version: "other" }, { ruleset_version: "other" }, { score_schema_version: "3" },
    { expected_reports: 2 }, { report_count_at_activation: 2 }, { activated_at: "unknown" },
    { accuracy_gate_corpus_id: "other" }, { accuracy_gate_corpus_version: "other" }, { accuracy_gate_sha256: "e".repeat(64) },
    { validation_manifest_sha256: "e".repeat(64) }, { membership_sha256: "e".repeat(64) }, { hydrated_payloads_sha256: "e".repeat(64) },
    { catalog_sha256: "e".repeat(64) }, { rules_artifact_format: "unknown" }, { rules_artifact_sha256: "e".repeat(64) },
  ])("fails closed for an inconsistent hypothetical active row: %j", change => {
    const sealed = seal();
    expect(verifyRuleCatalogRehearsal(sealed.bytes, { ...activeRow(sealed), ...change })).toBeNull();
  });

  it("rejects tampered artifact bytes and malformed shape even if a synthetic digest is recomputed", () => {
    const sealed = seal();
    const altered = JSON.parse(Buffer.from(sealed.bytes).toString());
    altered.rules[0].title = "Different rule";
    expect(verifyRuleCatalogRehearsal(encode(altered), activeRow(sealed))).toBeNull();
    const extra = JSON.parse(Buffer.from(sealed.bytes).toString());
    extra.unexpected = "private";
    const extraBytes = encode(extra);
    expect(verifyRuleCatalogRehearsal(extraBytes, { ...activeRow(sealed), rules_artifact_sha256: hash(extraBytes) })).toBeNull();
    expect(verifyRuleCatalogRehearsal(Buffer.alloc(MAX_RULE_CATALOG_ARTIFACT_BYTES + 1), activeRow(sealed))).toBeNull();
  });
});

describe("inactive lifecycle with actual sealed publication fixture", () => {
  const control = (sealed: Sealed) => ({ revision: 7, status: "active",
    memberIntegrity: "immutable-and-available", activeRelease: activeRow(sealed) });
  const target = (sealed: Sealed) => ({ revision: 7, releaseId: sealed.proposedPointer.id,
    artifactSha256: sealed.proposedPointer.rules_artifact_sha256, reason: "correction" as const });

  it("loads exactly the active digest with a byte bound, verifies and rechecks the authority", async () => {
    const sealed = seal();
    const state = control(sealed);
    const calls: unknown[] = [];
    const result = await readCurrentRuleCatalogRehearsal({
      readControl: async () => { calls.push("read"); return state; },
      readArtifact: async (digest, limit) => { calls.push([digest, limit]); return sealed.bytes; },
    });
    expect(calls).toEqual(["read", [sealed.proposedPointer.rules_artifact_sha256, MAX_RULE_CATALOG_ARTIFACT_BYTES], "read"]);
    expect(result).toEqual(verifyRuleCatalogRehearsal(sealed.bytes, state.activeRelease));
  });

  it.each([null, "retired", "unverified", "integrity-loss"])("does not fetch an object when authority is unavailable: %s", async status => {
    const sealed = seal();
    const state = control(sealed);
    let fetched = 0;
    const result = await readCurrentRuleCatalogRehearsal({
      readControl: async () => status === null ? null : status === "retired" ? { ...state, status } : { ...state, memberIntegrity: status },
      readArtifact: async () => { fetched++; return sealed.bytes; },
    });
    expect(result).toBeNull();
    expect(fetched).toBe(0);
  });

  it.each(["missing", "oversized", "corrupt", "throw"])("has no fallback for a %s artifact", async mode => {
    const sealed = seal();
    let reads = 0;
    const result = await readCurrentRuleCatalogRehearsal({
      readControl: async () => { reads++; return control(sealed); },
      readArtifact: async () => {
        if (mode === "throw") throw new Error("lost storage");
        if (mode === "missing") return null;
        if (mode === "oversized") return Buffer.alloc(MAX_RULE_CATALOG_ARTIFACT_BYTES + 1);
        return Buffer.from("corrupt");
      },
    });
    expect(result).toBeNull();
    expect(reads).toBe(1);
  });

  it.each(["revision", "retirement", "reactivation", "member-integrity", "manifest", "authority-loss"])(
    "rejects in-flight %s even after reading valid original bytes", async mode => {
      const sealed = seal();
      const state = control(sealed);
      let second: unknown = state;
      if (mode === "revision") second = { ...state, revision: 8 };
      if (mode === "retirement") second = proposeRuleCatalogRetirement(state, target(sealed))?.next;
      if (mode === "reactivation") second = { ...state, activeRelease: { ...state.activeRelease, activated_at: "2027-01-01T00:00:00.000Z" } };
      if (mode === "member-integrity") second = { ...state, memberIntegrity: "integrity-loss" };
      if (mode === "manifest") second = { ...state, activeRelease: { ...state.activeRelease, validation_manifest_sha256: "e".repeat(64) } };
      if (mode === "authority-loss") second = null;
      let reads = 0;
      expect(await readCurrentRuleCatalogRehearsal({
        readControl: async () => ++reads === 1 ? state : second,
        readArtifact: async () => sealed.bytes,
      })).toBeNull();
      expect(reads).toBe(2);
    },
  );

  it("captures initial snapshot before a mutable authority object is changed during artifact read", async () => {
    const sealed = seal();
    const state = control(sealed);
    expect(await readCurrentRuleCatalogRehearsal({
      readControl: async () => state,
      readArtifact: async () => { state.activeRelease.activated_at = "2027-01-01T00:00:00.000Z"; return sealed.bytes; },
    })).toBeNull();
  });

  it("proposes exact CAS retirement despite known integrity loss, but requires separate readback", () => {
    const sealed = seal();
    const state = { ...control(sealed), memberIntegrity: "integrity-loss" };
    const proposal = proposeRuleCatalogRetirement(state, target(sealed))!;
    expect(proposal).toMatchObject({ expectedRevision: 7, mutationAuthorized: false,
      next: { revision: 8, status: "retired", activeRelease: null, retiredReleaseId: sealed.proposedPointer.id,
        retiredArtifactSha256: sealed.proposedPointer.rules_artifact_sha256, reason: "correction" } });
    expect(state.activeRelease.active).toBe(1);
    expect(matchesRetiredRuleCatalogReadback(proposal, state)).toBe(false);
    expect(matchesRetiredRuleCatalogReadback(proposal, null)).toBe(false);
    expect(matchesRetiredRuleCatalogReadback(proposal, { ...proposal.next, revision: 9 })).toBe(false);
    expect(matchesRetiredRuleCatalogReadback(proposal, { ...proposal.next, retiredArtifactSha256: "e".repeat(64) })).toBe(false);
    expect(matchesRetiredRuleCatalogReadback(proposal, { ...proposal.next, activeRelease: state.activeRelease })).toBe(false);
    // Simulation only: a separate durable authority needs to supply this.
    expect(matchesRetiredRuleCatalogReadback(proposal, { ...proposal.next })).toBe(true);
    expect(proposeRuleCatalogRetirement(proposal.next, target(sealed))).toBeNull();
  });

  it("does not retire an unrelated pointer or allow stale, malformed, exhausted revisions", () => {
    const sealed = seal();
    const state = control(sealed);
    expect(proposeRuleCatalogRetirement(state, { ...target(sealed), revision: 6 })).toBeNull();
    expect(proposeRuleCatalogRetirement(state, { ...target(sealed), releaseId: "other" })).toBeNull();
    expect(proposeRuleCatalogRetirement(state, { ...target(sealed), artifactSha256: "e".repeat(64) })).toBeNull();
    expect(proposeRuleCatalogRetirement({ ...state, revision: "7" }, target(sealed))).toBeNull();
    expect(proposeRuleCatalogRetirement({ ...state, revision: Number.MAX_SAFE_INTEGER },
      { ...target(sealed), revision: Number.MAX_SAFE_INTEGER })).toBeNull();
  });
});

describe("lifecycle runtime boundary", () => {
  it("rejects invalid digest length and casing before any artifact fetch", async () => {
    const sealed = seal();
    for (const invalid of [sealed.proposedPointer.rules_artifact_sha256 + "\n", "A".repeat(64), "a".repeat(63)]) {
      const state = { revision: 7, status: "active", memberIntegrity: "immutable-and-available",
        activeRelease: { ...activeRow(sealed), rules_artifact_sha256: invalid } };
      let reads = 0;
      expect(await readCurrentRuleCatalogRehearsal({
        readControl: async () => state, readArtifact: async () => { reads++; return sealed.bytes; },
      })).toBeNull();
      expect(reads).toBe(0);
      expect(proposeRuleCatalogRetirement(state, { revision: 7, artifactSha256: invalid,
        releaseId: sealed.proposedPointer.id, reason: "retention" })).toBeNull();
    }
  });

  it("fails closed on malformed runtime retirement inputs and unauthorized readback flags", () => {
    const sealed = seal();
    const state = { revision: 7, status: "active", activeRelease: activeRow(sealed) };
    const target = { revision: 7, artifactSha256: sealed.proposedPointer.rules_artifact_sha256,
      releaseId: sealed.proposedPointer.id, reason: "withdrawal" };
    const proposal = proposeRuleCatalogRetirement(state, target)!;
    expect(proposeRuleCatalogRetirement(state, null)).toBeNull();
    expect(proposeRuleCatalogRetirement(null, target)).toBeNull();
    expect(proposeRuleCatalogRetirement(state, { get revision() { throw new Error("invalid"); } })).toBeNull();
    for (const invalid of [null, {}, { ...proposal, next: null }, { ...proposal, mutationAuthorized: true },
      { ...proposal, mutationAuthorized: undefined }, { ...proposal, next: { ...proposal.next, mutationAuthorized: true } },
      { get next() { throw new Error("invalid"); } }]) {
      expect(matchesRetiredRuleCatalogReadback(invalid, proposal.next)).toBe(false);
    }
    expect(matchesRetiredRuleCatalogReadback(proposal, { ...proposal.next, mutationAuthorized: true })).toBe(false);
    expect(matchesRetiredRuleCatalogReadback(proposal, { ...proposal.next, get revision() { throw new Error("invalid"); } })).toBe(false);
    expect(matchesRetiredRuleCatalogReadback(proposal, proposal.next)).toBe(true);
  });
});
