import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { rehearseBadgeProvenance } from "./team-badge-provenance-rehearsal";

const JOB = "00000000-0000-4000-8000-000000000001";
const SCAN = "00000000-0000-4000-8000-000000000002";
const BADGE = "00000000-0000-4000-8000-000000000003";
const ACQUISITION = "00000000-0000-4000-8000-000000000004";
const CALLBACK = "00000000-0000-4000-8000-000000000005";
const OTHER = "00000000-0000-4000-8000-000000000006";
const ID = "example.key-extension";
const BUILD = "a".repeat(40);
const HASH = "b".repeat(64);
const OTHER_HASH = "c".repeat(64);
const NOW = "2026-12-31T13:00:00.000Z";
const sha = text => createHash("sha256").update(text, "utf8").digest("hex");

function fixture(registry = "vs-marketplace", target_platform = "linux-x64") {
  const exact = { registry, extension_id: ID, version: "1.2.3-rc.1", target_platform, artifact_sha256: HASH };
  const claim = { job_id: JOB, runner_id: "github-actions", github_run_id: 98, attempt_count: 2, scanner_build: BUILD };
  const detail = {
    extension_id: ID, version: exact.version, source: registry,
    artifact_identity: { registry, extension_id: ID, version: exact.version, target_platform,
      sha256: HASH, original_registry_artifact: true, signature: {
        metadata_matches_artifact: true, package_integrity: { matched: true, actual: HASH, expected: HASH },
      } },
    analysis_status: "complete", decision: "review", public_outcome: "investigate",
    analysis_coverage: { status: "complete", coverage_percent: 100, executable_file_coverage_percent: 100,
      required_providers_complete: true, discovered_files: 42 },
  };
  const report_json = JSON.stringify({ metadata: { schema_version: "2.3", scanner_build: BUILD }, extensions: [detail] });
  const base = { extension_id: ID, version: exact.version, artifact_sha256: HASH };
  return {
    supportedScannerBuilds: [BUILD],
    // Registry is a future durable claim assertion, absent from current D1 rows.
    job: { id: JOB, extension_id: ID, version: exact.version, registry, target_platform,
      status: "complete", runner_id: claim.runner_id, github_run_id: claim.github_run_id,
      attempt_count: claim.attempt_count, expected_scanner_build: BUILD },
    acquisition: { ...exact, ...claim, receipt_id: ACQUISITION, registry_resolution_verified: true,
      archive_identity_verified: true, registry_integrity_verified: true },
    callback: { ...exact, ...claim, receipt_id: CALLBACK, acquisition_receipt_id: ACQUISITION,
      state: "accepted", scan_id: SCAN, report_payload_sha256: sha(report_json) },
    report: { ...base, scan_id: SCAN, job_id: JOB, report_json },
    badge: { ...base, id: BADGE, scan_id: SCAN, scan_job_id: JOB, mode: "exact_release",
      status: "ready", revoked_at: null, public_token: "fixture-only-token", visibility: "private" },
    binding: { ...exact, badge_id: BADGE, scan_id: SCAN },
  };
}

function bundleChange(input, change) {
  const bundle = JSON.parse(input.report.report_json);
  change(bundle, bundle.extensions[0], bundle.extensions[0].artifact_identity);
  input.report.report_json = JSON.stringify(bundle);
  input.callback.report_payload_sha256 = sha(input.report.report_json);
}

function expected(reason) {
  return { consistency: reason === "consistent" ? "consistent" : "unresolved", reason,
    provenanceVerified: false, currentTrustVerified: false, activationAuthorized: false };
}

describe("inactive exact badge provenance contract", () => {
  it.each([["vs-marketplace", "linux-x64"], ["openvsx", "universal"]])(
    "rehearses exact %s %s consistency without making a provenance or trust claim", (registry, platform) => {
      const input = fixture(registry, platform);
      const before = structuredClone(input);
      expect(rehearseBadgeProvenance(input)).toEqual(expected("consistent"));
      expect(input).toEqual(before);
      expect(JSON.stringify(rehearseBadgeProvenance(input))).not.toContain(input.badge.public_token);
    },
  );

  it.each([["allow", "clear"], ["allow", "expected_capability"], ["review", "explained_preventive_chain"], ["review", "investigate"], ["block", "preventive_block"], ["block", "confirmed_threat"]])("accepts a consistent complete %s/%s outcome without certifying trust", (decision, outcome) => {
    const input = fixture(); bundleChange(input, (_, detail) => { detail.decision = decision; detail.public_outcome = outcome; });
    expect(rehearseBadgeProvenance(input)).toEqual(expected("consistent"));
  });

  it("canonicalizes extension ID case and digest spelling but never release version case", () => {
    const input = fixture();
    input.badge.status = "stale";
    input.job.extension_id = "Example.Key-Extension";
    input.report.artifact_sha256 = HASH.toUpperCase();
    bundleChange(input, (_, detail, artifact) => { detail.extension_id = "Example.Key-Extension"; artifact.sha256 = HASH.toUpperCase(); });
    expect(rehearseBadgeProvenance(input)).toEqual(expected("consistent"));
    input.badge.version = input.badge.version.toUpperCase();
    expect(rehearseBadgeProvenance(input)).toEqual(expected("badge-or-binding-mismatch"));
  });

  it.each([
    ["no job", x => { delete x.job; }],
    ["no acquisition", x => { delete x.acquisition; }],
    ["no callback", x => { delete x.callback; }],
    ["unbound legacy badge", x => { delete x.binding; }],
  ])("fails closed: %s", (_, change) => {
    const input = fixture(); change(input);
    expect(rehearseBadgeProvenance(input)).toEqual(expected("missing-input"));
  });

  it.each([
    ["unqualified current D1 job", x => { delete x.job.registry; }],
    ["legacy alias", x => { x.job.registry = "marketplace"; }],
    ["implicit platform", x => { x.job.target_platform = ""; }],
    ["unknown platform", x => { x.job.target_platform = "unknown"; }],
    ["platform whitespace", x => { x.job.target_platform = "linux-x64\n"; }],
    ["latest instead of version", x => { x.job.version = "latest"; }],
    ["version whitespace", x => { x.job.version = "1.2.3\n"; }],
    ["noncanonical digest", x => { x.acquisition.artifact_sha256 += "\n"; }],
    ["unsupported build", x => { x.supportedScannerBuilds = ["f".repeat(40)]; }],
    ["unknown build", x => { x.job.expected_scanner_build = "unknown"; }],
    ["build trailing newline", x => { x.job.expected_scanner_build += "\n"; x.supportedScannerBuilds = [x.job.expected_scanner_build]; }],
    ["missing runner", x => { delete x.job.runner_id; }],
    ["inexact run", x => { x.job.github_run_id = "98"; }],
    ["invalid attempt", x => { x.job.attempt_count = 0; }],
    ["incomplete job", x => { x.job.status = "running"; }],
    ["contradictory known claim digest", x => { x.job.artifact_sha256 = OTHER_HASH; }],
  ])("requires a complete claimed identity: %s", (_, change) => {
    const input = fixture(); change(input);
    expect(rehearseBadgeProvenance(input)).toEqual(expected("unsupported-or-incomplete-claim"));
  });

  it.each([
    ["another job", x => { x.acquisition.job_id = OTHER; }],
    ["old attempt", x => { x.acquisition.attempt_count = 1; }],
    ["other runner", x => { x.acquisition.runner_id = "other"; }],
    ["other run", x => { x.acquisition.github_run_id = 99; }],
    ["wrong build", x => { x.acquisition.scanner_build = "f".repeat(40); }],
    ["cross-provider claim", x => { x.acquisition.registry = "openvsx"; }],
    ["different extension", x => { x.acquisition.extension_id = "other.extension"; }],
    ["different exact version", x => { x.acquisition.version = "1.2.3"; }],
    ["different platform", x => { x.acquisition.target_platform = "win32-x64"; }],
    ["missing acquisition identity", x => { delete x.acquisition.receipt_id; }],
    ["missing registry resolution attestation", x => { delete x.acquisition.registry_resolution_verified; }],
    ["unverified manifest", x => { x.acquisition.archive_identity_verified = false; }],
    ["unverified registry integrity", x => { x.acquisition.registry_integrity_verified = false; }],
  ])("rejects acquisition mismatch: %s", (_, change) => {
    const input = fixture(); change(input);
    expect(rehearseBadgeProvenance(input)).toEqual(expected("acquisition-mismatch"));
  });

  it.each([
    ["unknown callback", x => { x.callback.state = "received"; }],
    ["same receipt used twice", x => { x.callback.receipt_id = ACQUISITION; }],
    ["other acquisition", x => { x.callback.acquisition_receipt_id = OTHER; }],
    ["other job", x => { x.callback.job_id = OTHER; }],
    ["old attempt", x => { x.callback.attempt_count = 1; }],
    ["other runner", x => { x.callback.runner_id = "other"; }],
    ["other build", x => { x.callback.scanner_build = "f".repeat(40); }],
    ["other registry", x => { x.callback.registry = "openvsx"; }],
    ["other platform", x => { x.callback.target_platform = "universal"; }],
    ["callback digest conflict", x => { x.callback.artifact_sha256 = OTHER_HASH; }],
    ["missing payload digest", x => { delete x.callback.report_payload_sha256; }],
  ])("rejects callback mismatch: %s", (_, change) => {
    const input = fixture(); change(input);
    expect(rehearseBadgeProvenance(input)).toEqual(expected("callback-mismatch"));
  });

  it.each([
    ["different immutable report", x => { x.report.scan_id = OTHER; }],
    ["report linked to another job", x => { x.report.job_id = OTHER; }],
    ["report has other digest", x => { x.report.artifact_sha256 = OTHER_HASH; }],
    ["report has other release", x => { x.report.version = "2.0.0"; }],
    ["report has Unicode case-fold lookalike", x => { x.report.extension_id = "example.\u212Aey-extension"; }],
    ["report has other extension", x => { x.report.extension_id = "other.extension"; }],
  ])("rejects persisted report row mismatch: %s", (_, change) => {
    const input = fixture(); change(input);
    expect(rehearseBadgeProvenance(input)).toEqual(expected("report-row-mismatch"));
  });

  it("rejects changed report bytes even if artifact digest is unchanged", () => {
    const input = fixture();
    input.report.report_json += " ";
    expect(rehearseBadgeProvenance(input)).toEqual(expected("report-payload-mismatch"));
    input.report.report_json = "{";
    input.callback.report_payload_sha256 = sha(input.report.report_json);
    expect(rehearseBadgeProvenance(input)).toEqual(expected("report-payload-mismatch"));
  });

  it.each([
    ["different scanner build", b => { b.metadata.scanner_build = "f".repeat(40); }],
    ["unsupported report schema", b => { b.metadata.schema_version = "1"; }],
    ["malformed scanner version", b => { b.metadata.scanner_version = null; }],
    ["hosted static report", b => { b.metadata.scanner_version = "hosted-static"; }],
    ["multiple details", (b, d) => { b.extensions.push(d); }],
    ["malformed extra detail", b => { b.extensions.push("garbage"); }],
    ["missing artifact identity", (_, d) => { delete d.artifact_identity; }],
    ["legacy registry", (_, d, a) => { delete a.registry; }],
    ["artifact other provider", (_, d, a) => { a.registry = "openvsx"; }],
    ["detail provider conflict", (_, d) => { d.registry = "openvsx"; }],
    ["detail wrong source", (_, d) => { d.source = "openvsx"; }],
    ["detail Unicode case-fold lookalike", (_, d) => { d.extension_id = "example.\u212Aey-extension"; }],
    ["detail explicit null registry", (_, d) => { d.registry = null; }],
    ["detail wrong extension", (_, d) => { d.extension_id = "other.extension"; }],
    ["artifact wrong ID", (_, d, a) => { a.extension_id = "other.extension"; }],
    ["artifact wrong version", (_, d, a) => { a.version = "1.2.3"; }],
    ["artifact missing platform", (_, d, a) => { delete a.target_platform; }],
    ["artifact wrong platform", (_, d, a) => { a.target_platform = "win32-x64"; }],
    ["detail conflicting platform", (_, d) => { d.target_platform = "universal"; }],
    ["artifact wrong digest", (_, d, a) => { a.sha256 = OTHER_HASH; }],
    ["detail conflicting digest", (_, d) => { d.artifact_sha256 = OTHER_HASH; }],
  ])("rejects inconsistent decoded report even with matching payload digest: %s", (_, change) => {
    const input = fixture(); bundleChange(input, change);
    expect(rehearseBadgeProvenance(input)).toEqual(expected("report-identity-mismatch"));
  });

  it.each([
    ["missing original artifact attestation", (_, d, a) => { delete a.original_registry_artifact; }],
    ["explicit nonoriginal artifact", (_, d, a) => { a.original_registry_artifact = false; }],
    ["explicit null verified identity", (_, d, a) => { a.verified = null; }],
    ["explicit null registry integrity", (_, d, a) => { a.registry_integrity_mismatch = null; }],
    ["explicit null signature metadata", (_, d, a) => { a.signature.metadata_matches_artifact = null; }],
    ["explicit null package integrity digest", (_, d, a) => { a.signature.package_integrity.actual = null; }],
    ["unverified identity", (_, d, a) => { a.verified = false; }],
    ["registry integrity mismatch", (_, d, a) => { a.registry_integrity_mismatch = true; }],
    ["malformed explicit signature", (_, d, a) => { a.signature = []; }],
    ["null signature", (_, d, a) => { a.signature = null; }],
    ["malformed package integrity", (_, d, a) => { a.signature.package_integrity = ""; }],
    ["null package integrity", (_, d, a) => { a.signature.package_integrity = null; }],
    ["malformed inventory", (_, d) => { d.artifact_inventory = "not an object"; }],
    ["null inventory", (_, d) => { d.artifact_inventory = null; }],
    ["signature metadata conflict", (_, d, a) => { a.signature.metadata_matches_artifact = false; }],
    ["signature package conflict", (_, d, a) => { a.signature.package_integrity.matched = false; }],
    ["conflicting expected package hash", (_, d, a) => { a.signature.package_integrity.expected = OTHER_HASH; }],
    ["inventory contradicts identity signature", (_, d) => { d.artifact_inventory = { vsix_signature: { metadata_matches_artifact: false } }; }],
    ["incomplete analysis", (_, d) => { d.analysis_status = "incomplete"; }],
    ["incomplete decision", (_, d) => { d.decision = "incomplete"; }],
    ["malformed decision", (_, d) => { d.decision = ["allow"]; }],
    ["missing executable coverage", (_, d) => { delete d.analysis_coverage.executable_file_coverage_percent; }],
    ["partial file coverage", (_, d) => { d.analysis_coverage.coverage_percent = 99; }],
    ["malformed coverage percent", (_, d) => { d.analysis_coverage.coverage_percent = "100"; }],
    ["incomplete required providers", (_, d) => { d.analysis_coverage.required_providers_complete = false; }],
    ["empty dossier", (_, d) => { d.analysis_coverage.discovered_files = 0; }],
    ["conflicting top-level coverage", (_, d) => { d.coverage_percent = 10; }],
    ["missing explicit public outcome", (_, d) => { delete d.public_outcome; }],
    ["malformed public outcome", (_, d) => { d.public_outcome = ["investigate"]; }],
    ["unknown public outcome", (_, d) => { d.public_outcome = "unknown"; }],
    ["prototype key outcome", (_, d) => { d.public_outcome = "__proto__"; }],
    ["outcome contradicts decision", (_, d) => { d.public_outcome = "confirmed_threat"; }],
    ["incomplete public outcome", (_, d) => { d.public_outcome = "incomplete"; }],
  ])("rejects incomplete or contradictory evidence: %s", (_, change) => {
    const input = fixture(); bundleChange(input, change);
    expect(rehearseBadgeProvenance(input)).toEqual(expected("report-incomplete-or-contradictory"));
  });

  it.each([
    ["revocation timestamp on ready badge", x => { x.badge.revoked_at = NOW; }],
    ["missing explicit revocation state", x => { delete x.badge.revoked_at; }],
    ["revoked original badge", x => { x.badge.status = "revoked"; }],
    ["pending original badge", x => { x.badge.status = "pending"; }],
    ["mutable latest badge", x => { x.badge.mode = "latest"; }],
    ["legacy absent digest", x => { x.badge.artifact_sha256 = null; }],
    ["badge Unicode case-fold lookalike", x => { x.badge.extension_id = "example.\u212Aey-extension"; }],
    ["badge different digest", x => { x.badge.artifact_sha256 = OTHER_HASH; }],
    ["badge different report", x => { x.badge.scan_id = OTHER; }],
    ["badge different job", x => { x.badge.scan_job_id = OTHER; }],
    ["sidecar for another badge", x => { x.binding.badge_id = OTHER; }],
    ["sidecar for another report", x => { x.binding.scan_id = OTHER; }],
    ["sidecar other provider", x => { x.binding.registry = "openvsx"; }],
    ["sidecar other platform", x => { x.binding.target_platform = "win32-x64"; }],
    ["sidecar other version", x => { x.binding.version = "2.0.0"; }],
    ["sidecar other hash", x => { x.binding.artifact_sha256 = OTHER_HASH; }],
    ["noncanonical sidecar ID", x => { x.binding.extension_id = "Example.Key-Extension"; }],
    ["noncanonical sidecar hash", x => { x.binding.artifact_sha256 = HASH.toUpperCase(); }],
  ])("rejects legacy badge or sidecar mismatch: %s", (_, change) => {
    const input = fixture(); change(input);
    expect(rehearseBadgeProvenance(input)).toEqual(expected("badge-or-binding-mismatch"));
  });
});

const sql = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
for (const dir of ["migrations", "migrations-registry"]) {
  it("retains original rows and rejects real legacy job records in " + dir, () => {
    const input = fixture();
    const db = new DatabaseSync(":memory:");
    try {
      db.exec("PRAGMA foreign_keys=ON");
      for (const file of ["0003_private_guardrails.sql", "0008_team_badges.sql", "0009_team_badge_operational_fields.sql"]) {
        db.exec(sql("d1/" + dir + "/" + file));
      }
      db.exec(sql("d1/team-badge-identity-rehearsal/schema.sql"));
      db.prepare("INSERT INTO app_users(id,email,provider_subject,created_at,updated_at) VALUES (?,?,?,?,?)")
        .run("owner","fixture@example.invalid","owner-subject",NOW,NOW);
      db.prepare("INSERT INTO app_teams(id,name,slug,created_by,created_at) VALUES (?,?,?,?,?)")
        .run("team","Fixture","fixture","owner",NOW);
      db.prepare("INSERT INTO app_scan_jobs(id,extension_id,version,status,expected_scanner_build,target_platform,github_run_id,runner_id,attempt_count,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
        .run(JOB,ID,input.job.version,"complete",BUILD,input.job.target_platform,98,"github-actions",2,NOW,NOW);
      db.prepare("INSERT INTO app_scan_reports(scan_id,job_id,extension_id,version,artifact_sha256,report_json,created_at) VALUES (?,?,?,?,?,?,?)")
        .run(SCAN,JOB,ID,input.job.version,HASH,input.report.report_json,NOW);
      db.prepare("INSERT INTO app_team_badges(id,team_id,extension_id,badge_key,display_name,version,scan_id,scan_job_id,artifact_sha256,public_token,visibility,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(BADGE,"team",ID,"fixture-key","Fixture",input.job.version,SCAN,JOB,HASH,"fixture-only-token","private","ready",NOW,NOW);
      db.prepare("INSERT INTO app_team_badge_release_bindings VALUES(?,?,?,?,?,?,?)")
        .run(BADGE,SCAN,input.binding.registry,ID,input.binding.version,input.binding.target_platform,HASH);
      const rows = () => ({
        job: db.prepare("SELECT * FROM app_scan_jobs WHERE id=?").get(JOB),
        report: db.prepare("SELECT * FROM app_scan_reports WHERE scan_id=?").get(SCAN),
        badge: db.prepare("SELECT * FROM app_team_badges WHERE id=?").get(BADGE),
        binding: db.prepare("SELECT * FROM app_team_badge_release_bindings WHERE badge_id=?").get(BADGE),
      });
      const before = rows();
      // These real legacy rows do not persist a provider-bound claim. Even
      // supplying otherwise-matching synthetic future receipt projections
      // does not resolve them.
      expect(rehearseBadgeProvenance({ ...input, ...before })).toEqual(expected("unsupported-or-incomplete-claim"));
      // Only the explicit synthetic future claim projection adds the registry.
      // The resulting status is still consistency, not verified provenance.
      const candidate = { ...input, ...before, job: { ...before.job, registry: input.job.registry } };
      expect(rehearseBadgeProvenance(candidate)).toEqual(expected("consistent"));
      const mismatched = { ...candidate, binding: { ...before.binding, registry: "openvsx" } };
      expect(rehearseBadgeProvenance(mismatched)).toEqual(expected("badge-or-binding-mismatch"));
      expect(rows()).toEqual(before);
      expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    } finally { db.close(); }
  });
}
