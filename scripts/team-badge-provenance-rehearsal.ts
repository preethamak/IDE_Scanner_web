import { createHash } from "node:crypto";
import { gateTargetPlatform } from "../lib/gateRelationshipReview.mjs";
import { isConcreteVersion } from "../lib/marketplaceVersion";
import { baselineEligible, monitoringRegistry } from "../lib/teamMonitoring";
import { normalizeArtifactIdentity } from "../lib/trustLedger";
import { PUBLIC_OUTCOMES, type PublicOutcome } from "../lib/publicOutcome";

// Offline-only input contract. No app imports this module. Neither a matching
// receipt nor a digest supplied by the caller authenticates its source.
type Row = Record<string, unknown>;
type ExactIdentity = {
  registry: "vs-marketplace" | "openvsx";
  extension_id: string;
  version: string;
  target_platform: string;
  artifact_sha256: string;
};
type RehearsalReason =
  | "missing-input"
  | "unsupported-or-incomplete-claim"
  | "acquisition-mismatch"
  | "callback-mismatch"
  | "report-row-mismatch"
  | "report-payload-mismatch"
  | "report-identity-mismatch"
  | "report-incomplete-or-contradictory"
  | "badge-or-binding-mismatch"
  | "consistent";

export type BadgeProvenanceRehearsal = {
  consistency: "consistent" | "unresolved";
  reason: RehearsalReason;
  provenanceVerified: false;
  currentTrustVerified: false;
  activationAuthorized: false;
};

// Same decoded input limit as the current scan callback. This rehearsal accepts
// only inline stored report JSON, not compressed pointers or arbitrary links.
const MAX_REPORT_BYTES = 50 * 1024 * 1024;
const HASH = /^[a-f0-9]{64}$/i;
const BUILD = /^[a-f0-9]{40}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const JOB = /^(?:candidate-)?[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const RUNNER = /^[a-zA-Z0-9._:-]{1,120}$/;

function result(reason: RehearsalReason): BadgeProvenanceRehearsal {
  return {
    consistency: reason === "consistent" ? "consistent" : "unresolved",
    reason, provenanceVerified: false, currentTrustVerified: false, activationAuthorized: false,
  };
}

function record(value: unknown): Row | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Row : null;
}

function matchesPattern(value: unknown, pattern: RegExp): value is string {
  return typeof value === "string" && pattern.exec(value)?.[0] === value;
}

function positiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function sameDigest(value: unknown, expected: string): boolean {
  return matchesPattern(value, HASH) && value.toLowerCase() === expected;
}

function concreteVersion(value: unknown): value is string {
  // Sidecar schema is bounded to 64 characters; scanner's concrete version
  // parser excludes latest/wildcards. Preserve the exact case of the version.
  return typeof value === "string" && value.length <= 64 && value.trim() === value && isConcreteVersion(value);
}

function identity(value: Row, hash: unknown): ExactIdentity | null {
  const registry = monitoringRegistry(value.registry);
  const platform = gateTargetPlatform(value.target_platform);
  // For this future binding, only the persisted canonical registry spelling
  // is allowed. Legacy aliases, unknown providers and implicit/default-empty
  // platforms must be resolved by acquisition, never guessed here.
  if (!registry || value.registry !== registry || !platform || platform.trim() !== platform || platform !== platform.toLowerCase()
    || typeof value.extension_id !== "string" || value.extension_id.length > 256
    || value.extension_id.trim() !== value.extension_id || !concreteVersion(value.version)
    || !matchesPattern(hash, HASH)) return null;
  try {
    const normalized = normalizeArtifactIdentity({
      extension_id: value.extension_id, version: value.version, registry, artifact_sha256: hash,
    });
    return {
      registry, extension_id: normalized.extension_id.toLowerCase(), version: normalized.version,
      target_platform: platform, artifact_sha256: normalized.artifact_sha256,
    };
  } catch { return null; }
}

function sameIdentity(value: ExactIdentity | null, expected: ExactIdentity): boolean {
  return Boolean(value && value.registry === expected.registry && value.extension_id === expected.extension_id
    && value.version === expected.version && value.target_platform === expected.target_platform
    && value.artifact_sha256 === expected.artifact_sha256);
}

function sameExtensionId(value: unknown, expected: ExactIdentity): boolean {
  // Lowercasing a raw Unicode string is not proof of an ASCII extension ID.
  // Reuse the existing artifact identity parser before comparing ID case.
  if (typeof value !== "string" || value.trim() !== value || value.length > 256) return false;
  try {
    return normalizeArtifactIdentity({ ...expected, extension_id: value }).extension_id.toLowerCase() === expected.extension_id;
  } catch { return false; }
}

function sameRelease(value: Row, expected: ExactIdentity): boolean {
  return sameExtensionId(value.extension_id, expected)
    && value.version === expected.version && sameDigest(value.artifact_sha256, expected.artifact_sha256);
}

function sameClaimAttempt(value: Row, job: Row): boolean {
  return value.job_id === job.id && value.attempt_count === job.attempt_count
    && value.runner_id === job.runner_id && value.github_run_id === job.github_run_id
    && value.scanner_build === job.expected_scanner_build;
}

function coherentOutcome(outcome: unknown, decision: unknown): boolean {
  return typeof outcome === "string" && Object.prototype.hasOwnProperty.call(PUBLIC_OUTCOMES, outcome)
    && outcome !== "incomplete" && PUBLIC_OUTCOMES[outcome as PublicOutcome].tone === decision;
}

function noSignatureContradiction(value: unknown, expected: string): boolean {
  if (value === undefined) return true;
  const signature = record(value);
  if (!signature || (signature.metadata_matches_artifact !== undefined && signature.metadata_matches_artifact !== true)) return false;
  if (signature.package_integrity === undefined) return true;
  const integrity = record(signature.package_integrity);
  return Boolean(integrity && (integrity.matched === undefined || integrity.matched === true)
    && (integrity.metadata_mismatch === undefined || integrity.metadata_mismatch === false)
    && (integrity.actual === undefined || sameDigest(integrity.actual, expected))
    && (integrity.expected === undefined || sameDigest(integrity.expected, expected)));
}

/**
 * Exercise a future independently attested exact-release binding using
 * synthetic D1-shaped records. All inputs are evidence projections from a
 * future trusted adapter, not request-body assertions. The job registry and
 * receipts are NOT persisted today. Do not fabricate them from a report,
 * catalog, watch, token, or provider name. A consistent result proves only
 * cross-record agreement within these inputs, not cryptographic provenance,
 * authorization, freshness, provider/platform support or migration readiness.
 */
export function rehearseBadgeProvenance(input: unknown): BadgeProvenanceRehearsal {
  const container = record(input);
  const job = record(container?.job);
  const acquisition = record(container?.acquisition);
  const callback = record(container?.callback);
  const report = record(container?.report);
  const badge = record(container?.badge);
  const binding = record(container?.binding);
  if (!job || !acquisition || !callback || !report || !badge || !binding) return result("missing-input");

  // The expected build set is an independently configured allowlist in this
  // contract, not a digest invented by the report sender.
  const builds = container?.supportedScannerBuilds;
  const expected = identity(job, acquisition.artifact_sha256);
  if (!expected || (job.artifact_sha256 != null && !sameDigest(job.artifact_sha256, expected.artifact_sha256))
    || !matchesPattern(job.id, JOB) || job.status !== "complete"
    || !positiveInteger(job.attempt_count) || !positiveInteger(job.github_run_id)
    || !matchesPattern(job.runner_id, RUNNER) || !matchesPattern(job.expected_scanner_build, BUILD)
    || !Array.isArray(builds) || !builds.length || !builds.every(value => matchesPattern(value, BUILD))
    || !builds.includes(job.expected_scanner_build)) return result("unsupported-or-incomplete-claim");

  // The acquired digest is known only after downloading exact bytes. It is
  // linked to the persisted claim attempt by separate authenticated evidence.
  if (!matchesPattern(acquisition.receipt_id, UUID) || !sameClaimAttempt(acquisition, job)
    || acquisition.registry_resolution_verified !== true || acquisition.archive_identity_verified !== true
    || acquisition.registry_integrity_verified !== true
    || !sameIdentity(identity(acquisition, acquisition.artifact_sha256), expected)) return result("acquisition-mismatch");

  if (!matchesPattern(callback.receipt_id, UUID) || callback.receipt_id === acquisition.receipt_id
    || callback.acquisition_receipt_id !== acquisition.receipt_id || callback.state !== "accepted"
    || !sameClaimAttempt(callback, job) || !matchesPattern(callback.scan_id, UUID)
    || !sameIdentity(identity(callback, callback.artifact_sha256), expected)
    || !matchesPattern(callback.report_payload_sha256, HASH)) return result("callback-mismatch");

  // The accepted callback must name the immutable stored report, not merely
  // an artifact that happens to share the requested version or digest.
  if (report.scan_id !== callback.scan_id || report.job_id !== job.id
    || !sameRelease(report, expected)) return result("report-row-mismatch");

  let bundle: Row | null;
  if (typeof report.report_json !== "string" || !report.report_json
    || Buffer.byteLength(report.report_json, "utf8") > MAX_REPORT_BYTES
    || !sameDigest(callback.report_payload_sha256, createHash("sha256").update(report.report_json, "utf8").digest("hex"))) {
    return result("report-payload-mismatch");
  }
  try { bundle = record(JSON.parse(report.report_json)); }
  catch { return result("report-payload-mismatch"); }
  const metadata = record(bundle?.metadata);
  const entries = Array.isArray(bundle?.extensions) ? bundle.extensions : Object.values(record(bundle?.extensions) || {});
  const detail = entries.length === 1 ? record(entries[0]) : null;
  const artifact = record(detail?.artifact_identity);
  if (!metadata || metadata.schema_version !== "2.3" || metadata.scanner_build !== job.expected_scanner_build
    || (metadata.scanner_version !== undefined && (typeof metadata.scanner_version !== "string"
      || metadata.scanner_version.includes("hosted-static"))) || !detail || !artifact
    || !sameExtensionId(detail.extension_id, expected)
    || detail.version !== expected.version
    || (detail.artifact_sha256 !== undefined && !sameDigest(detail.artifact_sha256, expected.artifact_sha256))
    || (detail.source !== undefined && monitoringRegistry(detail.source) !== expected.registry)
    || (detail.registry !== undefined && monitoringRegistry(detail.registry) !== expected.registry)
    || (detail.target_platform !== undefined && detail.target_platform !== expected.target_platform)
    || !sameIdentity(identity(artifact, artifact.sha256), expected)) return result("report-identity-mismatch");

  const coverage = record(detail.analysis_coverage);
  const inventory = record(detail.artifact_inventory);
  if (artifact.original_registry_artifact !== true || (artifact.verified !== undefined && artifact.verified !== true)
    || (artifact.registry_integrity_mismatch !== undefined && artifact.registry_integrity_mismatch !== false)
    || (detail.artifact_inventory !== undefined && !inventory)
    || !noSignatureContradiction(artifact.signature, expected.artifact_sha256)
    || !noSignatureContradiction(inventory?.vsix_signature, expected.artifact_sha256)
    || !coverage || coverage.status !== "complete" || coverage.coverage_percent !== 100
    || coverage.executable_file_coverage_percent !== 100 || coverage.required_providers_complete !== true
    || !positiveInteger(coverage.discovered_files)
    || !baselineEligible({ analysis_status: detail.analysis_status, coverage_percent: coverage.coverage_percent,
      artifact_sha256: expected.artifact_sha256 })
    || (detail.coverage_percent !== undefined && detail.coverage_percent !== 100)
    || (typeof detail.decision !== "string" || !["allow", "review", "block"].includes(detail.decision))
    || !coherentOutcome(detail.public_outcome, detail.decision)) return result("report-incomplete-or-contradictory");

  // This validates an already-existing candidate sidecar. It does not create
  // a binding, issue a token, change visibility/status or authorize reuse.
  if (!matchesPattern(badge.id, UUID) || badge.mode !== "exact_release" || badge.revoked_at !== null
    || (typeof badge.status !== "string" || !["ready", "stale"].includes(badge.status))
    || badge.scan_id !== report.scan_id || badge.scan_job_id !== job.id || !sameRelease(badge, expected)
    || binding.badge_id !== badge.id || binding.scan_id !== report.scan_id
    || binding.extension_id !== expected.extension_id || binding.artifact_sha256 !== expected.artifact_sha256
    || !sameIdentity(identity(binding, binding.artifact_sha256), expected)) return result("badge-or-binding-mismatch");

  return result("consistent");
}
