import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { parseFreshProviderRequest, parseScanAttempt } from "../lib/scanAttemptFence";
import { isConcreteVersion } from "../lib/marketplaceVersion";
import { MARKETPLACE_CAPTURE_DOMAIN, parseUniqueCapturedJson, rehearseMarketplaceCapture } from "./marketplace-capture-rehearsal.mjs";
import { rehearseIndependentAcquisition } from "./independent-acquisition-rehearsal.mjs";

// Inactive adapter contract. No callers in routes/workers; no network, keys,
// storage, or authority activation. Do not feed a diagnostic match to a ledger.
const MAX_WIRE = 10 * 1024 * 1024;
const MAX_DECODED = 50 * 1024 * 1024;
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const object = v => v !== null && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype;
const exact = (v, keys) => object(v) && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v,k));
const digest = v => typeof v === "string" && /^[a-f0-9]{64}$/.exec(v)?.[0] === v;
const uuid = v => typeof v === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.exec(v)?.[0] === v;
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
const outcome = (reason, receiptBound=false) => ({
  reason, receiptBound, provenanceVerified:false, activationAuthorized:false, consumableEvidence:null,
});

// This input is the trusted authentication boundary, NOT a field accepted from
// scanner JSON. The current shared callback HMAC alone cannot identify a
// separate scanner principal or authenticate the independent provider capture.
function callbackExpectation(authenticatedCallback, claim, authority) {
  if (!exact(authenticatedCallback, ["wire_body","content_encoding","body_sha256","scanner_principal"]) ||
      !Buffer.isBuffer(authenticatedCallback.wire_body) ||
      authenticatedCallback.wire_body.length < 1 || authenticatedCallback.wire_body.length > MAX_WIRE ||
      !digest(authenticatedCallback.body_sha256) || sha(authenticatedCallback.wire_body)!==authenticatedCallback.body_sha256 ||
      !authority || typeof authenticatedCallback.scanner_principal !== "string" ||
      authenticatedCallback.scanner_principal !== authority.scanner_principal ||
      !["identity","gzip"].includes(authenticatedCallback.content_encoding)) return null;
  const wire = authenticatedCallback.wire_body;
  const decoded = authenticatedCallback.content_encoding==="gzip"
    ? gunzipSync(wire,{maxOutputLength:MAX_DECODED}) : wire;
  const payload = parseUniqueCapturedJson(decoded, MAX_DECODED);
  // Only the already-authenticated success shape. No prepared objects,
  // caller keys, self-asserted evidence, or omitted fresh-generation fields.
  if (!exact(payload, ["job_id","scan_generation","scan_attempt","provider_request","bundle"]) ||
      payload.job_id !== claim.job_id || payload.scan_generation !== claim.scan_generation ||
      !same(parseScanAttempt(payload.scan_attempt),claim.attempt) ||
      !same(parseFreshProviderRequest(payload.provider_request),claim.provider_request) ||
      !object(payload.bundle) || !object(payload.bundle.metadata) ||
      payload.bundle.metadata.scanner_build !== claim.attempt.scanner_build) return null;
  const extensions = payload.bundle.extensions;
  const slot = claim.provider_request;
  // The current scanner emits an array. The web writer also accepts a map
  // and preserves its key in compaction: never permit a contradictory key.
  const entries = Array.isArray(extensions) ? extensions : object(extensions) &&
    exact(extensions,[slot.extension_id]) ? [extensions[slot.extension_id]] : [];
  if (entries.length !== 1 || !object(entries[0])) return null;
  const detail = entries[0], identity = detail.artifact_identity;
  if (!object(identity) || identity.extension_id !== slot.extension_id || identity.version !== slot.version ||
      identity.registry !== slot.registry || identity.target_platform !== slot.target_platform || !digest(identity.sha256) ||
      (Object.hasOwn(detail,"extension_id") && detail.extension_id!==slot.extension_id) ||
      (Object.hasOwn(detail,"version") && detail.version!==slot.version) ||
      (Object.hasOwn(detail,"artifact_sha256") && detail.artifact_sha256!==identity.sha256) ||
      (Object.hasOwn(detail,"registry") && detail.registry!==slot.registry) ||
      (Object.hasOwn(detail,"target_platform") && detail.target_platform!==slot.target_platform) ||
      (Object.hasOwn(detail,"source") && detail.source!==slot.registry)) return null;
  return {artifact_sha256:identity.sha256, callback_sha256:authenticatedCallback.body_sha256};
}

/**
 * Intended seam for the future independently authenticated provider capture.
 * Instead of trusting a receipt's opaque listing ID or integrity digest,
 * derive both from #258's raw exact-release transcript; bind them to the
 * current persisted #250 claim and the exact authenticated callback wire body.
 * Verify the #253 signature and compare the canonical integrity bytes that
 * #256 would read back. Even a perfectly matching synthetic transcript must
 * NOT become consumable evidence. There is deliberately no boolean or generic
 * metadata field that can make this adapter grant provenance.
 */
export function verifyNativeAcquisitionEvidence({ claim, authenticatedCallback, authority, envelope, capture, registryIntegrityReadback, now }={}) {
  try {
    if (!exact(claim,["scan_generation","job_id","provider_request","attempt","claimed_at"]) ||
        !uuid(claim.scan_generation) || !uuid(claim.job_id)) return outcome("invalid-claim");
    const slot = parseFreshProviderRequest(claim.provider_request);
    const attempt = parseScanAttempt(claim.attempt);
    if (!slot || !attempt || !isConcreteVersion(slot.version)) return outcome("invalid-claim");
    // Open VSX compatibility IDs can be copied from Marketplace or reassigned
    // by Open VSX. No native immutable listing identity is established here.
    if (slot.registry==="openvsx") return outcome("openvsx-native-identity-unavailable");
    const current = { ...claim, provider_request:slot, attempt };
    const callback = callbackExpectation(authenticatedCallback,current,authority);
    if (!callback) return outcome("callback-binding-mismatch");
    if (!exact(capture,["before","download","after"]) || !Buffer.isBuffer(capture.download?.body))
      return outcome("invalid-provider-capture");
    const captureResult = rehearseMarketplaceCapture({
      providerRequest:slot,expectedArtifact:{artifact_sha256:callback.artifact_sha256,artifact_bytes:capture.download.body.length},
      before:capture.before,download:capture.download,after:capture.after,claimedAt:claim.claimed_at,now,
    });
    if (!captureResult.matched) return outcome(captureResult.reason);
    const evidence = captureResult.integrityEvidence;
    const binding = {
      scan_generation:claim.scan_generation,job_id:claim.job_id,provider_request:slot,
      listing_id:evidence.listing.listing_id,attempt,callback_sha256:callback.callback_sha256,
      artifact_sha256:evidence.artifact_sha256,artifact_bytes:evidence.artifact_bytes,
    };
    const verified = rehearseIndependentAcquisition({binding,claimedAt:claim.claimed_at,authority,envelope,now});
    if (!verified.matched) return outcome(verified.reason);
    const receipt = JSON.parse(envelope.payload);
    if (receipt.registry_integrity_sha256 !== captureResult.registry_integrity_sha256 ||
        receipt.observed_at !== evidence.observed_at) return outcome("receipt-capture-mismatch");
    // This is exactly the domain-prefixed byte sequence #258 hashed and #256
    // expects to read. Plain JSON serialization or any alternate representation
    // is not a valid readback of this evidence.
    const expectedReadback = Buffer.from(MARKETPLACE_CAPTURE_DOMAIN+JSON.stringify(evidence),"utf8");
    if (!Buffer.isBuffer(registryIntegrityReadback) || !expectedReadback.equals(registryIntegrityReadback) ||
        sha(registryIntegrityReadback)!==receipt.registry_integrity_sha256) return outcome("integrity-readback-mismatch");
    // #258 has no independent transport authentication, archive identity or
    // provider authenticity proof. A signed assertion cannot fill that gap.
    // No current input can turn this diagnostic result into usable evidence.
    return outcome("provider-provenance-unverified",true);
  } catch {
    return outcome("invalid-native-evidence");
  }
}
