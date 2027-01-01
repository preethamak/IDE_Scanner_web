import { createHash, createPublicKey, verify } from "node:crypto";
import { parseFreshProviderRequest, parseScanAttempt } from "../lib/scanAttemptFence";
import { isConcreteVersion } from "../lib/marketplaceVersion";

// Inactive rehearsal; no route, worker, or allocator imports this module.
// Trust policy and expectations must be loaded independently of scanner input.
export const ACQUISITION_DOMAIN = "abscissa:independent-provider-acquisition:v1\n";
const MAX_AGE_MS = 15 * 60 * 1000;
const MAX_BYTES = 512 * 1024 * 1024;
const text = (value, regex) => typeof value === "string" && regex.exec(value)?.[0] === value;
const digest = value => text(value, /^[a-f0-9]{64}$/);
const opaque = value => text(value, /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/);
const uuid = value => text(value, /^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
const exact = (value, keys) => value !== null && typeof value === "object" &&
  Object.getPrototypeOf(value) === Object.prototype &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const instant = value => {
  if (!text(value, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value ? ms : null;
};

function normalizeBinding(row) {
  if (!exact(row, ["scan_generation","job_id","provider_request","listing_id","attempt","callback_sha256","artifact_sha256","artifact_bytes"])) return null;
  const provider_request = parseFreshProviderRequest(row.provider_request);
  const attempt = parseScanAttempt(row.attempt);
  if (!uuid(row.scan_generation) || !uuid(row.job_id) || !provider_request || !attempt ||
      !isConcreteVersion(provider_request.version) || !opaque(row.listing_id) || !digest(row.callback_sha256) || !digest(row.artifact_sha256) ||
      !Number.isSafeInteger(row.artifact_bytes) || row.artifact_bytes < 1 || row.artifact_bytes > MAX_BYTES) return null;
  return { scan_generation: row.scan_generation, job_id: row.job_id, provider_request, listing_id: row.listing_id,
    attempt, callback_sha256: row.callback_sha256, artifact_sha256: row.artifact_sha256, artifact_bytes: row.artifact_bytes };
}

function normalizeReceipt(row) {
  if (!exact(row, ["schema_version","method","evidence_id","authority_id","key_sha256","binding","registry_integrity_sha256","observed_at","issued_at","expires_at"])) return null;
  const binding = normalizeBinding(row.binding);
  if (row.schema_version !== 1 || row.method !== "independent-exact-registry-download-sha256" ||
      !opaque(row.evidence_id) || !opaque(row.authority_id) || !digest(row.key_sha256) || !binding ||
      !digest(row.registry_integrity_sha256) || [row.observed_at,row.issued_at,row.expires_at].some(v => instant(v) === null)) return null;
  return { schema_version: 1, method: row.method, evidence_id: row.evidence_id, authority_id: row.authority_id,
    key_sha256: row.key_sha256, binding, registry_integrity_sha256: row.registry_integrity_sha256,
    observed_at: row.observed_at, issued_at: row.issued_at, expires_at: row.expires_at };
}

function result(reason, receipt = null) {
  return { matched: reason === "matched", reason, signatureVerified: reason === "matched",
    evidenceId: receipt?.evidence_id ?? null, provenanceVerified: false, activationAuthorized: false };
}

/**
 * Rehearse signature and exact identity agreement. Trusted binding is a future
 * projection from persisted claim + independent listing resolver + authenticated
 * scanner callback. Trusted authority is operator-controlled configuration, not
 * a receipt field: pinned key, scoped provider, principal mapping, active dates.
 * No raw key or authority setting accepted from the scanner payload.
 */
export function rehearseIndependentAcquisition({ binding, claimedAt, authority, envelope, now } = {}) {
  try {
    const expected = normalizeBinding(binding);
    const claimed = instant(claimedAt);
    const current = instant(now);
    if (!expected || claimed === null || current === null || claimed > current) return result("invalid-expectation");
    if (!exact(authority, ["authority_id","scanner_principal","registry","public_key_pem","key_sha256","not_before","not_after","revoked"]) ||
      !opaque(authority.authority_id) || !opaque(authority.scanner_principal) ||
      authority.authority_id === authority.scanner_principal || authority.authority_id === expected.attempt.runner_id ||
      authority.registry !== expected.provider_request.registry || authority.revoked !== false ||
      typeof authority.public_key_pem !== "string" || authority.public_key_pem.length > 2048 || !digest(authority.key_sha256)) return result("untrusted-authority");
    const starts = instant(authority.not_before), ends = instant(authority.not_after);
    if (starts === null || ends === null || starts > current || ends <= current) return result("untrusted-authority");
    // Reject private PEM or noncanonical/concatenated input before accepting trust.
    if (!authority.public_key_pem.startsWith("-----BEGIN PUBLIC KEY-----\n")) return result("untrusted-authority");
    const key = createPublicKey(authority.public_key_pem);
    if (key.asymmetricKeyType !== "ed25519" ||
      key.export({type:"spki",format:"pem"}) !== authority.public_key_pem ||
      createHash("sha256").update(key.export({type:"spki",format:"der"})).digest("hex") !== authority.key_sha256) return result("untrusted-authority");
    if (!exact(envelope, ["payload","signature"]) || typeof envelope.payload !== "string" ||
        Buffer.byteLength(envelope.payload, "utf8") > 8192 || !text(envelope.signature, /^[a-f0-9]{128}$/)) return result("invalid-envelope");
    const receipt = normalizeReceipt(JSON.parse(envelope.payload));
    // Exact wire form prevents duplicate keys, whitespace, noncanonical order,
    // number aliases and normalization-based signature ambiguity.
    if (!receipt || envelope.payload !== JSON.stringify(receipt)) return result("invalid-envelope");
    if (receipt.authority_id !== authority.authority_id || receipt.key_sha256 !== authority.key_sha256) return result("untrusted-authority");
    if (!verify(null, Buffer.from(ACQUISITION_DOMAIN + envelope.payload, "utf8"), key, Buffer.from(envelope.signature, "hex"))) return result("invalid-signature");
    if (JSON.stringify(receipt.binding) !== JSON.stringify(expected)) return result("binding-mismatch");
    const observed = instant(receipt.observed_at), issued = instant(receipt.issued_at), expiry = instant(receipt.expires_at);
    if (observed < claimed || observed < starts || issued < observed || issued > current ||
        expiry <= current || expiry <= issued || expiry > ends ||
        expiry - observed > MAX_AGE_MS || current - observed > MAX_AGE_MS) return result("stale-evidence");
    return result("matched", receipt);
  } catch {
    return result("invalid-evidence");
  }
}
