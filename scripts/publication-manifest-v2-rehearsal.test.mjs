import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { validatePublicationManifest, MAX_PUBLICATION_REPORTS } from "./publication-manifest.mjs";
import { canonicalEvidenceDigest, observeLatestArtifact } from "./incremental-publication-observation.mjs";
import {
  validatePublicationManifestV2, MAX_MANIFEST_V2_VARIANTS, DISTINCT_CANONICAL_ID_TARGET,
} from "./publication-manifest-v2-rehearsal.mjs";

const sha = value => createHash("sha256").update(value).digest("hex");
const at = "2026-12-31T10:00:00.000Z";

function entry(index, overrides = {}) {
  const identity = {
    registry: "vs-marketplace", extension_id: "fixture.key-" + index,
    version: "1.2.3-rc.1", target_platform: "linux-x64",
    ...overrides,
  };
  const artifact_hash = overrides.artifact_hash || sha(JSON.stringify(identity));
  const scan_id = "scan-" + index, acquisition_evidence_id = "evidence-" + index;
  const report_payload_sha256 = sha("report-" + index);
  const signature = { metadata_matches_artifact: true, package_integrity: { actual: artifact_hash, expected: artifact_hash, matched: true } };
  const registry_integrity_sha256 = canonicalEvidenceDigest(signature);
  const exact = {
    registry: identity.registry, extension_id: identity.extension_id,
    version: identity.version, target_platform: identity.target_platform,
  };
  return {
    member: { ...exact, artifact_hash, scan_id, acquisition_evidence_id, report_payload_sha256, decision: "review" },
    acquisition: {
      ...exact, schema_version: 1, latest: true, verification_method: "exact-registry-download-sha256",
      source_evidence_id: acquisition_evidence_id, artifact_sha256: artifact_hash,
      artifact_bytes: 1234, registry_integrity_sha256, observed_at: at, artifact_verified_at: at,
    },
    report: {
      scan_id, extension_id: exact.extension_id, version: exact.version,
      artifact_sha256: artifact_hash, report_payload_sha256, registry_integrity_sha256,
      artifact_identity: { ...exact, sha256: artifact_hash, original_registry_artifact: true, signature },
      analysis_status: "complete", coverage_percent: 100, decision: "review", canonical_validation_passed: true,
    },
  };
}

const counts = (artifact_variants, provider_releases = artifact_variants, provider_extensions = provider_releases,
  canonical_extension_ids = provider_extensions) => ({ artifact_variants, provider_releases, provider_extensions, canonical_extension_ids });

function scenario(entries = [entry(1)], expected_counts = counts(entries.length)) {
  return {
    manifest: { schema_version: 2, expected_counts, members: entries.map(row => row.member) },
    evidence: { acquisitions: entries.map(row => row.acquisition), reports: entries.map(row => row.report) },
  };
}

const validate = ({ manifest, evidence }) => validatePublicationManifestV2(manifest, evidence);
function result(expectedCounts, target = false) {
  return {
    schema_version: 2, counts: expectedCounts, candidate_distinct_id_target_met: target,
    provenance_verified: false, publication_verified: false, current_freshness_verified: false, activation_authorized: false,
  };
}

describe("offline v2 publication identity", () => {
  it("separates equal extension/version/platform names across both providers", () => {
    const a = entry(1), b = entry(2, { extension_id: a.member.extension_id, registry: "openvsx" });
    const input = scenario([a, b], counts(2, 2, 2, 1));
    input.evidence.reports.reverse();
    input.evidence.acquisitions.reverse();
    const before = structuredClone(input);
    expect(validate(input)).toEqual(result(counts(2, 2, 2, 1)));
    expect(input).toEqual(before);
  });

  it("counts same provider release platform variants without inflating extension count", () => {
    const a = entry(1), b = entry(2, { extension_id: a.member.extension_id, target_platform: "win32-x64" });
    expect(validate(scenario([a, b], counts(2, 1, 1, 1)))).toEqual(result(counts(2, 1, 1, 1)));
  });

  it("preserves exact version spelling when multiple versions share one provider extension", () => {
    const a = entry(1), b = entry(2, { extension_id: a.member.extension_id, version: "1.2.3-RC.1" });
    expect(validate(scenario([a, b], counts(2, 2, 1, 1)))).toEqual(result(counts(2, 2, 1, 1)));
  });

  it("allows same bytes in different providers or platforms only with independent acquisition and scan identity", () => {
    const a = entry(1);
    const b = entry(2, { extension_id: a.member.extension_id, registry: "openvsx", artifact_hash: a.member.artifact_hash });
    const c = entry(3, { extension_id: a.member.extension_id, target_platform: "win32-x64", artifact_hash: a.member.artifact_hash });
    expect(validate(scenario([a, b, c], counts(3, 2, 2, 1)))).toEqual(result(counts(3, 2, 2, 1)));
  });

  it("requires independent canonical report readback and accepts ASCII case-insensitive native ID/hash spelling", () => {
    const input = scenario();
    const report = input.evidence.reports[0];
    report.extension_id = report.extension_id.toUpperCase();
    report.artifact_identity.extension_id = report.artifact_identity.extension_id.toUpperCase();
    report.artifact_sha256 = report.artifact_sha256.toUpperCase();
    report.artifact_identity.sha256 = report.artifact_identity.sha256.toUpperCase();
    expect(validate(input)).toEqual(result(counts(1)));
  });

  it("matches actual exact-byte observer fields without establishing publication/provenance", async () => {
    const bytes = Buffer.from("synthetic provider artifact bytes", "utf8");
    const privateDigest = sha(bytes);
    const a = entry(1, { artifact_hash: privateDigest });
    const { registry, extension_id, version, target_platform } = a.member;
    const requested = { registry, extension_id, version, target_platform };
    const integrity = { metadata_matches_artifact: true, package_integrity: { actual: privateDigest, expected: privateDigest, matched: true } };
    a.acquisition = await observeLatestArtifact({
      requested, resolution: { ...requested, latest: true, registry_resolution_verified: true,
        archive_identity_verified: true, source_evidence_id: a.member.acquisition_evidence_id, registry_integrity: integrity },
      chunks: [bytes], observedAt: at, now: Date.parse(at),
    });
    a.report.registry_integrity_sha256 = a.acquisition.registry_integrity_sha256;
    a.report.artifact_identity.signature = integrity;
    expect(validate(scenario([a]))).toEqual(result(counts(1)));
  });

  it("does not assert freshness for historical exact evidence", () => {
    const input = scenario();
    input.evidence.acquisitions[0].latest = false;
    input.evidence.acquisitions[0].observed_at = "2020-01-01T00:00:00.000Z";
    input.evidence.acquisitions[0].artifact_verified_at = "2020-01-01T00:00:01.000Z";
    expect(validate(input)).toEqual(result(counts(1)));
  });

  it("keeps v1 validation and envelope isolated", () => {
    const input = scenario();
    const legacy = input.manifest.members[0];
    expect(validatePublicationManifest([legacy]).artifact_count).toBe(1);
    // Current activators extract report.extensions, not members. A valid
    // v2-only envelope cannot pass that path, without changing either v1 writer.
    expect(() => validatePublicationManifest(Array.isArray(input.manifest.extensions) ? input.manifest.extensions : [])).toThrow("at least one extension");
    expect(() => validatePublicationManifestV2({ extensions: [legacy] }, input.evidence)).toThrow("members-only");
  });

  it("rejects duplicate exact tuples and conflicting digest replacements even with different scan/evidence IDs", () => {
    const a = entry(1);
    const duplicate = entry(2, { extension_id: a.member.extension_id, artifact_hash: a.member.artifact_hash });
    const conflict = entry(3, { extension_id: a.member.extension_id, artifact_hash: sha("changed bytes") });
    expect(() => validate(scenario([a, duplicate], counts(2, 1, 1, 1)))).toThrow("Duplicate exact-release");
    expect(() => validate(scenario([a, conflict], counts(2, 1, 1, 1)))).toThrow("Conflicting immutable digest");
  });

  it("rejects a reused scan or acquisition ID across distinct variants", () => {
    const input = scenario([entry(1), entry(2)]);
    input.manifest.members[1].scan_id = input.manifest.members[0].scan_id;
    expect(() => validate(input)).toThrow("reuses a scan");
    const second = scenario([entry(1), entry(2)]);
    second.manifest.members[1].acquisition_evidence_id = second.manifest.members[0].acquisition_evidence_id;
    expect(() => validate(second)).toThrow("reuses an acquisition");
  });

  it.each([
    ["legacy schema", x => { x.manifest.schema_version = 1; }],
    ["string schema", x => { x.manifest.schema_version = "2"; }],
    ["dual envelope", x => { x.manifest.extensions = x.manifest.members; }],
    ["empty members", x => { x.manifest.members = []; }],
    ["too many variants", x => { x.manifest.members = Array(MAX_MANIFEST_V2_VARIANTS + 1).fill(x.manifest.members[0]); }],
  ])("rejects invalid v2 envelope: %s", (_, change) => {
    const input = scenario(); change(input);
    expect(() => validate(input)).toThrow("members-only");
  });

  it.each([
    ["missing declared counts", x => { delete x.manifest.expected_counts; }],
    ["omitted canonical ID count", x => { delete x.manifest.expected_counts.canonical_extension_ids; }],
    ["string count", x => { x.manifest.expected_counts.artifact_variants = "1"; }],
    ["extra ambiguous count", x => { x.manifest.expected_counts.extensions = 1; }],
    ["unsafe count", x => { x.manifest.expected_counts.provider_extensions = Number.MAX_SAFE_INTEGER; }],
  ])("rejects incomplete count declarations: %s", (_, change) => {
    const input = scenario(); change(input);
    expect(() => validate(input)).toThrow("four v2 counts");
  });

  it.each(["artifact_variants", "provider_releases", "provider_extensions", "canonical_extension_ids"])(
    "rejects incorrect declared %s", field => {
      const input = scenario(); input.manifest.expected_counts[field] = 2;
      expect(() => validate(input)).toThrow("coverage counts do not match");
    },
  );

  it.each([
    ["missing provider", m => { delete m.registry; }],
    ["unknown provider", m => { m.registry = "unknown"; }],
    ["legacy provider alias", m => { m.registry = "marketplace"; }],
    ["unknown platform", m => { m.target_platform = "unknown"; }],
    ["implicit platform", m => { m.target_platform = ""; }],
    ["missing platform", m => { delete m.target_platform; }],
    ["noncanonical platform", m => { m.target_platform = "Linux-X64"; }],
    ["platform trailing newline", m => { m.target_platform = "linux-x64\n"; }],
    ["wildcard release", m => { m.version = "*"; }],
    ["latest release", m => { m.version = "latest"; }],
    ["trailing newline version", m => { m.version += "\n"; }],
    ["noncanonical ID", m => { m.extension_id = m.extension_id.toUpperCase(); }],
    ["Unicode ID lookalike", m => { m.extension_id = "fixture.\u212Aey-1"; }],
    ["oversized ID", m => { m.extension_id = "fixture." + "a".repeat(256); }],
    ["invalid ID", m => { m.extension_id = "fixture"; }],
    ["missing artifact hash", m => { delete m.artifact_hash; }],
    ["uppercase artifact hash", m => { m.artifact_hash = "A".repeat(64); }],
    ["digest whitespace", m => { m.artifact_hash += "\n"; }],
    ["missing scan", m => { delete m.scan_id; }],
    ["uppercase scan identity", m => { m.scan_id = "SCAN-1"; }],
    ["missing acquisition ID", m => { delete m.acquisition_evidence_id; }],
    ["missing report payload identity", m => { delete m.report_payload_sha256; }],
    ["coerced decision", m => { m.decision = ["review"]; }],
  ])("rejects malformed exact member identity: %s", (_, change) => {
    const input = scenario(); change(input.manifest.members[0]);
    expect(() => validate(input)).toThrow("Invalid exact-release identity");
  });

  it("reuses the v1 core decision boundary and rejects incomplete/invalid decisions", () => {
    for (const value of ["incomplete", "unknown", ""]) {
      const input = scenario(); input.manifest.members[0].decision = value;
      expect(() => validate(input)).toThrow("Invalid v1-compatible core fields");
    }
  });

  it.each(["acquisitions", "reports"])("rejects missing or excess %s evidence", field => {
    for (const mode of ["missing", "extra"]) {
      const input = scenario();
      if (mode === "missing") input.evidence[field] = [];
      else input.evidence[field].push(input.evidence[field][0]);
      expect(() => validate(input)).toThrow("evidence count must equal");
    }
  });

  it.each([["acquisitions", "source_evidence_id"], ["reports", "scan_id"]])("rejects duplicate %s evidence identities", (field, key) => {
    const input = scenario([entry(1), entry(2)]);
    input.evidence[field][1][key] = input.evidence[field][0][key];
    expect(() => validate(input)).toThrow("malformed or duplicate identity");
  });

  it.each([
    ["unreferenced evidence identity", a => { a.source_evidence_id = "other-evidence"; }],
    ["legacy unknown provider", a => { delete a.registry; }],
    ["other provider", a => { a.registry = "openvsx"; }],
    ["different platform", a => { a.target_platform = "universal"; }],
    ["unknown platform", a => { a.target_platform = "none"; }],
    ["different extension", a => { a.extension_id = "other.extension"; }],
    ["different release", a => { a.version = "2.0.0"; }],
    ["different artifact bytes", a => { a.artifact_sha256 = sha("other"); }],
    ["missing verification method", a => { delete a.verification_method; }],
    ["legacy schema", a => { a.schema_version = 0; }],
    ["missing latest classification", a => { delete a.latest; }],
    ["missing registry integrity digest", a => { delete a.registry_integrity_sha256; }],
    ["missing byte count", a => { delete a.artifact_bytes; }],
    ["oversized byte count", a => { a.artifact_bytes = 512 * 1024 * 1024 + 1; }],
    ["unordered timestamps", a => { a.artifact_verified_at = "2026-12-30T10:00:00.000Z"; }],
    ["noncanonical cutoff", a => { a.observed_at = "2026-12-31T10:00:00Z"; }],
  ])("rejects acquisition evidence mismatch: %s", (_, change) => {
    const input = scenario(); change(input.evidence.acquisitions[0]);
    expect(() => validate(input)).toThrow("Acquisition identity mismatch");
  });

  it("rejects coordinated digest projections for a malformed native signature missing observed package hash", () => {
    const input = scenario();
    const report = input.evidence.reports[0];
    delete report.artifact_identity.signature.package_integrity.actual;
    const digest = canonicalEvidenceDigest(report.artifact_identity.signature);
    report.registry_integrity_sha256 = digest;
    input.evidence.acquisitions[0].registry_integrity_sha256 = digest;
    expect(() => validate(input)).toThrow("Canonical report identity mismatch");
  });

  it.each([
    ["unreferenced scan identity", r => { r.scan_id = "other-scan"; }],
    ["other outer extension", r => { r.extension_id = "other.extension"; }],
    ["Unicode outer case-fold lookalike", r => { r.extension_id = "fixture.\u212Aey-1"; }],
    ["other outer release", r => { r.version = "2.0.0"; }],
    ["other outer artifact hash", r => { r.artifact_sha256 = sha("other"); }],
    ["conflicting outer provider", r => { r.registry = "openvsx"; }],
    ["conflicting outer platform", r => { r.target_platform = "universal"; }],
    ["legacy missing native identity", r => { delete r.artifact_identity; }],
    ["legacy native provider missing", r => { delete r.artifact_identity.registry; r.registry = "vs-marketplace"; }],
    ["other native provider", r => { r.artifact_identity.registry = "openvsx"; }],
    ["other native extension", r => { r.artifact_identity.extension_id = "other.extension"; }],
    ["other native version", r => { r.artifact_identity.version = "2.0.0"; }],
    ["other native digest", r => { r.artifact_identity.sha256 = sha("other"); }],
    ["other native platform", r => { r.artifact_identity.target_platform = "universal"; }],
    ["missing native platform", r => { delete r.artifact_identity.target_platform; r.target_platform = "linux-x64"; }],
    ["missing original registry attestation", r => { delete r.artifact_identity.original_registry_artifact; }],
    ["explicit nonoriginal registry artifact", r => { r.artifact_identity.original_registry_artifact = false; }],
    ["contradictory native verification", r => { r.artifact_identity.verified = false; }],
    ["contradictory registry integrity", r => { r.artifact_identity.registry_integrity_mismatch = true; }],
    ["missing native signature", r => { delete r.artifact_identity.signature; }],
    ["empty native signature", r => { r.artifact_identity.signature = {}; }],
    ["changed extra native signature metadata", r => { r.artifact_identity.signature.unexpected_metadata = "changed"; }],
    ["malformed explicit signature", r => { r.artifact_identity.signature = null; }],
    ["signature metadata mismatch", r => { r.artifact_identity.signature = { metadata_matches_artifact: false }; }],
    ["signature expected hash conflict", r => { r.artifact_identity.signature = { package_integrity: { expected: sha("other") } }; }],
    ["changed immutable report payload", r => { r.report_payload_sha256 = sha("other report"); }],
    ["changed registry integrity digest", r => { r.registry_integrity_sha256 = sha("other integrity"); }],
    ["incomplete report", r => { r.analysis_status = "incomplete"; }],
    ["coerced coverage", r => { r.coverage_percent = "100"; }],
    ["partial coverage", r => { r.coverage_percent = 99; }],
    ["other decision", r => { r.decision = "allow"; }],
    ["missing canonical row gate projection", r => { delete r.canonical_validation_passed; }],
  ])("rejects canonical report projection mismatch: %s", (_, change) => {
    const input = scenario(); change(input.evidence.reports[0]);
    expect(() => validate(input)).toThrow("Canonical report identity mismatch");
  });
});

describe("v2 candidate 10k coverage distinction", () => {
  it("keeps the existing per-manifest bound and exact 10k canonical ID target", () => {
    expect(MAX_MANIFEST_V2_VARIANTS).toBe(MAX_PUBLICATION_REPORTS);
    expect(DISTINCT_CANONICAL_ID_TARGET).toBe(10_000);
  });

  it("accepts 10k distinct canonical IDs without claiming that reports were published", () => {
    const rows = Array.from({ length: 10_000 }, (_, i) => entry(i, { registry: i % 2 ? "openvsx" : "vs-marketplace" }));
    expect(validate(scenario(rows, counts(10_000)))).toEqual(result(counts(10_000), true));
  });

  it("does not treat 10k cross-provider listings as 10k distinct canonical IDs", () => {
    const rows = Array.from({ length: 10_000 }, (_, i) =>
      entry(i, { extension_id: "fixture.key-" + Math.floor(i / 2), registry: i % 2 ? "openvsx" : "vs-marketplace" }));
    expect(validate(scenario(rows, counts(10_000, 10_000, 10_000, 5_000))))
      .toEqual(result(counts(10_000, 10_000, 10_000, 5_000)));
  });

  it("does not treat 10k platform variants as 10k releases or extensions", () => {
    const rows = Array.from({ length: 10_000 }, (_, i) =>
      entry(i, { extension_id: "fixture.key-" + Math.floor(i / 2), target_platform: i % 2 ? "win32-x64" : "linux-x64" }));
    expect(validate(scenario(rows, counts(10_000, 5_000, 5_000, 5_000))))
      .toEqual(result(counts(10_000, 5_000, 5_000, 5_000)));
  });
});
