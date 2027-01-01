import { canonicalEvidenceDigest } from "./incremental-publication-observation.mjs";
import { gateTargetPlatform } from "../lib/gateRelationshipReview.mjs";
import { MAX_PUBLICATION_REPORTS, validatePublicationManifest } from "./publication-manifest.mjs";

// OFFLINE ONLY. Existing v1 builders/activators must not import this module.
// Preserve the current per-manifest bound pending a measured rollout review.
export const MAX_MANIFEST_V2_VARIANTS = MAX_PUBLICATION_REPORTS;
export const DISTINCT_CANONICAL_ID_TARGET = 10_000;
const MAX_ARTIFACT_BYTES = 512 * 1024 * 1024; // current exact-byte observer limit
const SHA256 = /^[a-f0-9]{64}$/i;
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]*\.[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const VERSION = /^[0-9][0-9A-Za-z.+-]{0,127}$/; // exact observation version grammar
const SCAN_ID = /^[a-z0-9][a-z0-9._:-]{0,159}$/;
const EVIDENCE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/;
const COUNT_KEYS = ["artifact_variants", "provider_releases", "provider_extensions", "canonical_extension_ids"];

function object(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : null;
}

function exactMatch(value, pattern) {
  // JS '$' can match before a terminal newline. Require the entire string.
  return typeof value === "string" && pattern.exec(value)?.[0] === value;
}

function digest(value, canonical = true) {
  return exactMatch(value, SHA256) && (!canonical || value === value.toLowerCase());
}

function extensionId(value, canonical = true) {
  // Validate the raw ASCII ID before lowercasing, not Unicode case folds.
  return typeof value === "string" && value.length <= 256 && exactMatch(value, ID)
    && (!canonical || value === value.toLowerCase());
}

function identity(row, hash, canonicalIdAndHash = true) {
  if (!object(row) || !["vs-marketplace", "openvsx"].includes(row.registry)
    || !extensionId(row.extension_id, canonicalIdAndHash)
    || !exactMatch(row.version, VERSION)
    || !gateTargetPlatform(row.target_platform) || row.target_platform.trim() !== row.target_platform
    || row.target_platform !== row.target_platform.toLowerCase()
    || !digest(hash, canonicalIdAndHash)) return null;
  return [row.registry, row.extension_id.toLowerCase(), row.version, row.target_platform, hash.toLowerCase()];
}

function key(values) {
  // Tuple encoding avoids delimiter ambiguities between identity components.
  return JSON.stringify(values);
}

function sameIdentity(actual, expected) {
  return actual !== null && key(actual) === key(expected);
}

function instant(value) {
  if (!exactMatch(value, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value ? ms : null;
}

function indexEvidence(rows, field, pattern, expectedLength, label) {
  if (!Array.isArray(rows) || rows.length !== expectedLength) {
    throw new Error(label + " evidence count must equal the manifest variant count.");
  }
  const indexed = new Map();
  for (const row of rows) {
    if (!object(row) || !exactMatch(row[field], pattern) || indexed.has(row[field])) {
      throw new Error(label + " evidence contains a malformed or duplicate identity.");
    }
    indexed.set(row[field], row);
  }
  return indexed;
}

function acquisitionMatches(acquisition, expected) {
  if (!acquisition || acquisition.schema_version !== 1
    || acquisition.verification_method !== "exact-registry-download-sha256"
    || typeof acquisition.latest !== "boolean"
    || !sameIdentity(identity(acquisition, acquisition.artifact_sha256), expected)
    || !digest(acquisition.registry_integrity_sha256)
    || !Number.isSafeInteger(acquisition.artifact_bytes)
    || acquisition.artifact_bytes < 1 || acquisition.artifact_bytes > MAX_ARTIFACT_BYTES) return false;
  // Observation timestamps are only checked for canonical syntax and ordering.
  // Neither archival nor future-dated inputs establish current freshness.
  const observed = instant(acquisition.observed_at), verified = instant(acquisition.artifact_verified_at);
  return observed !== null && verified !== null && verified >= observed;
}

function nativeIntegrityConsistent(artifact, expectedHash, expectedIntegrityHash) {
  if (artifact.original_registry_artifact !== true
    || (artifact.verified !== undefined && artifact.verified !== true)
    || (artifact.registry_integrity_mismatch !== undefined && artifact.registry_integrity_mismatch !== false)) return false;
  const signature = object(artifact.signature);
  if (!signature || !Object.keys(signature).length
    || (signature.metadata_matches_artifact !== undefined && signature.metadata_matches_artifact !== true)) return false;
  // Use the same canonical digest as the exact-byte observer and reuse gate.
  // A separate copied digest field cannot hide changed native metadata.
  try {
    if (canonicalEvidenceDigest(signature) !== expectedIntegrityHash) return false;
  } catch { return false; }
  const integrity = object(signature.package_integrity);
  return Boolean(integrity && (integrity.matched === undefined || integrity.matched === true)
    && (integrity.metadata_mismatch === undefined || integrity.metadata_mismatch === false)
    && digest(integrity.actual, false) && integrity.actual.toLowerCase() === expectedHash
    && (integrity.expected === undefined || (digest(integrity.expected, false) && integrity.expected.toLowerCase() === expectedHash)));
}

function reportMatches(report, member, acquisition, expected) {
  const artifact = object(report?.artifact_identity);
  // The outer persisted row must not be replaced with a latest/catalog alias.
  // Registry and platform must come from the native nested report identity,
  // never from outer registry discovery or the requested manifest member.
  return Boolean(report && artifact && extensionId(report.extension_id, false)
    && report.extension_id.toLowerCase() === expected[1] && report.version === expected[2]
    && digest(report.artifact_sha256, false) && report.artifact_sha256.toLowerCase() === expected[4]
    && (report.registry === undefined || report.registry === expected[0])
    && (report.target_platform === undefined || report.target_platform === expected[3])
    && sameIdentity(identity(artifact, artifact.sha256, false), expected)
    && nativeIntegrityConsistent(artifact, expected[4], acquisition.registry_integrity_sha256)
    && digest(report.report_payload_sha256) && report.report_payload_sha256 === member.report_payload_sha256
    && digest(report.registry_integrity_sha256) && report.registry_integrity_sha256 === acquisition.registry_integrity_sha256
    && report.analysis_status === "complete" && report.coverage_percent === 100
    && report.decision === member.decision && report.canonical_validation_passed === true);
}

/**
 * Rehearse v2 candidate acceptance using separately hydrated acquisition and
 * immutable canonical-report identity projections. A passing structure is
 * NOT independently authenticated evidence, publication, freshness, or
 * permission to activate. v1 does not understand this envelope.
 *
 * Acquisition projections use the existing exact-download observation
 * fields. The future adapter must authenticate them and provide one distinct,
 * exact-variant evidence ID. Report projections are from an independent
 * exact scan readback after the existing canonical/row checks, including
 * digest of the stored report bytes and canonical registry integrity record.
 * Do not synthesize either projection from manifest fields.
 */
export function validatePublicationManifestV2(manifest, evidence) {
  if (!object(manifest) || manifest.schema_version !== 2 || Object.hasOwn(manifest, "extensions")
    || !Array.isArray(manifest.members) || manifest.members.length < 1
    || manifest.members.length > MAX_MANIFEST_V2_VARIANTS) {
    throw new Error("A bounded v2 members-only manifest is required.");
  }
  const declared = object(manifest.expected_counts);
  if (!declared || Object.keys(declared).length !== COUNT_KEYS.length
    || !COUNT_KEYS.every(name => Object.hasOwn(declared, name)
      && Number.isSafeInteger(declared[name]) && declared[name] > 0
      && declared[name] <= MAX_MANIFEST_V2_VARIANTS)) {
    throw new Error("All four v2 counts must be explicitly declared.");
  }
  const count = manifest.members.length;
  const acquisitions = indexEvidence(evidence?.acquisitions, "source_evidence_id", EVIDENCE_ID, count, "Acquisition");
  const reports = indexEvidence(evidence?.reports, "scan_id", SCAN_ID, count, "Report");

  const variants = new Map();
  const scanIds = new Set(), acquisitionIds = new Set(), providerReleases = new Set();
  const providerExtensions = new Set(), canonicalIds = new Set();

  for (const [index, member] of manifest.members.entries()) {
    const expected = identity(member, member?.artifact_hash);
    if (!expected || !exactMatch(member.scan_id, SCAN_ID)
      || !exactMatch(member.acquisition_evidence_id, EVIDENCE_ID)
      || !digest(member.report_payload_sha256)
      || typeof member.decision !== "string" || member.decision.trim() !== member.decision) {
      throw new Error("Invalid exact-release identity at v2 member " + index + ".");
    }
    // Reuse v1's core artifact digest/decision/scan-ID check for a single
    // member. Do NOT reuse v1's cohort-wide ID/version uniqueness: it is
    // deliberately lossy across registries and artifact platforms.
    try { validatePublicationManifest([member]); }
    catch { throw new Error("Invalid v1-compatible core fields at v2 member " + index + "."); }

    const variant = key(expected.slice(0, 4));
    if (variants.has(variant)) {
      throw new Error(variants.get(variant) === expected[4]
        ? "Duplicate exact-release artifact variant."
        : "Conflicting immutable digest for the same provider release/platform.");
    }
    if (scanIds.has(member.scan_id)) throw new Error("Manifest reuses a scan identity.");
    if (acquisitionIds.has(member.acquisition_evidence_id)) throw new Error("Manifest reuses an acquisition identity.");

    const acquisition = acquisitions.get(member.acquisition_evidence_id);
    if (!acquisitionMatches(acquisition, expected)) throw new Error("Acquisition identity mismatch at v2 member " + index + ".");
    const report = reports.get(member.scan_id);
    if (!reportMatches(report, member, acquisition, expected)) throw new Error("Canonical report identity mismatch at v2 member " + index + ".");

    variants.set(variant, expected[4]);
    scanIds.add(member.scan_id);
    acquisitionIds.add(member.acquisition_evidence_id);
    providerReleases.add(key(expected.slice(0, 3)));
    providerExtensions.add(key(expected.slice(0, 2)));
    canonicalIds.add(expected[1]);
  }

  // One-to-one evidence binding means extra/unreferenced evidence cannot
  // silently satisfy a missing member. No candidate count is returned on
  // partial validation or a mismatch.
  if (scanIds.size !== reports.size || acquisitionIds.size !== acquisitions.size) {
    throw new Error("Unreferenced or missing exact-release evidence.");
  }

  const counts = {
    artifact_variants: variants.size,
    provider_releases: providerReleases.size,
    provider_extensions: providerExtensions.size,
    canonical_extension_ids: canonicalIds.size,
  };
  if (!COUNT_KEYS.every(name => declared[name] === counts[name])) {
    throw new Error("Declared v2 coverage counts do not match the verified structure.");
  }
  return {
    schema_version: 2,
    counts,
    candidate_distinct_id_target_met: counts.canonical_extension_ids >= DISTINCT_CANONICAL_ID_TARGET,
    provenance_verified: false,
    publication_verified: false,
    current_freshness_verified: false,
    activation_authorized: false,
  };
}
