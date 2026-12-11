import { extensionRelationships } from "@/lib/extensionRelationships";

const EXTENSION_ID = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_.-]+$/;
const SHA256 = /^[a-f0-9]{64}$/i;
const VERSION = /^[A-Za-z0-9][A-Za-z0-9.+_-]{0,79}$/;
const STATUSES = new Set([
  "scanned",
  "already_scanned_as_requested_target",
  "skipped_self_reference",
  "acquisition_failed",
  "not_scanned_limit_reached",
  "not_scanned",
]);

export function exportRelationshipEvidence(value: unknown) {
  const declared = [];
  const resolution = [];
  for (const entry of extensionRelationships(value)) {
    if (!EXTENSION_ID.test(entry.extensionId)) continue;
    const identity = {
      extension_id: entry.extensionId,
      relationship: entry.relationship === "extensionPack" ? "extension_pack" : "extension_dependency",
    };
    declared.push(identity);
    if (!entry.resolution) continue;
    const { status, extensionId = "", version = "", artifactSha256 = "" } = entry.resolution;
    resolution.push({
      ...identity,
      status: STATUSES.has(status) ? status : "not_scanned",
      resolved_extension_id: EXTENSION_ID.test(extensionId) ? extensionId.toLowerCase() : null,
      resolved_version: VERSION.test(version) ? version : null,
      resolved_artifact_sha256: SHA256.test(artifactSha256) ? artifactSha256.toLowerCase() : null,
    });
  }
  return {
    declared,
    resolution,
    requires_separate_review: resolution.length < declared.length || resolution.some((result) =>
      result.status !== "scanned" ||
      result.resolved_extension_id !== result.extension_id ||
      !result.resolved_version ||
      !result.resolved_artifact_sha256,
    ),
  };
}
