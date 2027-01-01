import { createHash } from "node:crypto";
import { rehearseIndependentAcquisition } from "./independent-acquisition-rehearsal.mjs";

// INACTIVE, synchronous SQLite fixture only. These small limits bound fixture
// memory/CPU, not production payload limits. No route or worker imports this.
const MAX_FIXTURE_BYTES = 4 * 1024 * 1024;
const MAX_INTEGRITY_BYTES = 64 * 1024;
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const validBytes = (value, limit) => value instanceof Uint8Array && value.byteLength > 0 && value.byteLength <= limit;
const result = reason => ({
  consumed: reason === "consumed", reason, provenanceVerified: false, activationAuthorized: false,
});

/**
 * Only the caller's trusted, separately loaded verification expectation is
 * accepted here. Raw callback bytes have already been authenticated upstream;
 * these digest checks do not authenticate the scanner or storage channel.
 */
export function consumeAcquisitionForRehearsal({ db, input, artifactReadback, registryIntegrityReadback, callbackReadback } = {}) {
  let began = false;
  try {
    // Snapshot the JSON expectation: no async callback or mutation between
    // signature verification, byte checks and the transaction.
    const expectation = structuredClone(input);
    const verification = rehearseIndependentAcquisition(expectation);
    if (!verification.matched) return result(verification.reason);
    const receipt = JSON.parse(expectation.envelope.payload);
    const binding = receipt.binding;

    if (!validBytes(artifactReadback, MAX_FIXTURE_BYTES) ||
        artifactReadback.byteLength !== binding.artifact_bytes || sha256(artifactReadback) !== binding.artifact_sha256)
      return result("artifact-readback-mismatch");
    if (!validBytes(registryIntegrityReadback, MAX_INTEGRITY_BYTES) ||
        sha256(registryIntegrityReadback) !== receipt.registry_integrity_sha256)
      return result("integrity-readback-mismatch");
    if (!validBytes(callbackReadback, MAX_FIXTURE_BYTES) || sha256(callbackReadback) !== binding.callback_sha256)
      return result("callback-readback-mismatch");

    const envelopeSha = sha256(Buffer.from(JSON.stringify({payload:expectation.envelope.payload,signature:expectation.envelope.signature}), "utf8"));
    const a = binding.attempt, p = binding.provider_request;
    const attemptKey = [binding.scan_generation, binding.job_id, a.attempt_count];
    const foreignKeys = db.prepare("PRAGMA foreign_keys").get()?.foreign_keys;
    if (foreignKeys !== 1 && foreignKeys !== 1n) return result("storage-unavailable");
    db.exec("BEGIN IMMEDIATE");
    began = true;
    const current = db.prepare(`SELECT 1 FROM rehearsal_current_acquisition_claim
      WHERE scan_generation=? AND job_id=? AND attempt_count=? AND runner_id=?
      AND github_run_id=? AND scanner_build=? AND registry=? AND extension_id=?
      AND version=? AND target_platform=? AND claimed_at=?`)
      .get(...attemptKey, a.runner_id, a.github_run_id, a.scanner_build,
        p.registry, p.extension_id, p.version, p.target_platform, expectation.claimedAt);
    if (!current) {
      db.exec("ROLLBACK"); began = false;
      return result("claim-mismatch");
    }
    const prior = db.prepare(`SELECT 1 FROM rehearsal_acquisition_consumption
      WHERE evidence_id=? OR envelope_sha256=? OR (scan_generation=? AND job_id=? AND attempt_count=?)`)
      .get(receipt.evidence_id, envelopeSha, ...attemptKey);
    if (prior) {
      db.exec("ROLLBACK"); began = false;
      return result("already-consumed");
    }
    const insert = db.prepare(`INSERT INTO rehearsal_acquisition_consumption
      (evidence_id,envelope_sha256,scan_generation,job_id,attempt_count,authority_id,
       authority_key_sha256,listing_id,callback_sha256,artifact_sha256,artifact_bytes,registry_integrity_sha256,consumed_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(receipt.evidence_id,envelopeSha,...attemptKey,receipt.authority_id,receipt.key_sha256,binding.listing_id,
        binding.callback_sha256,binding.artifact_sha256,binding.artifact_bytes,
        receipt.registry_integrity_sha256,expectation.now);
    if (insert.changes !== 1 && insert.changes !== 1n) throw new Error("receipt insert count");
    db.exec("COMMIT"); began = false;
    return result("consumed");
  } catch {
    if (began) {
      try { db.exec("ROLLBACK"); } catch { /* unavailable fixture: never claim a success */ }
    }
    return result("storage-unavailable");
  }
}
