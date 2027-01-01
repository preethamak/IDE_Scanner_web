import { createHash, randomUUID } from "node:crypto";
import { rehearseIndependentAcquisition } from "./independent-acquisition-rehearsal.mjs";
import { deriveQuarantineProjection } from "./report-quarantine-rehearsal.mjs";

// INACTIVE, synchronous SQLite fixture only. These small limits bound fixture
// memory/CPU, not production payload limits. No route or worker imports this.
const MAX_FIXTURE_BYTES = 4 * 1024 * 1024;
const MAX_INTEGRITY_BYTES = 64 * 1024;
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const validBytes = (value, limit) => value instanceof Uint8Array && value.byteLength > 0 && value.byteLength <= limit;
const result = reason => ({
  consumed: reason === "consumed", reason, provenanceVerified: false, activationAuthorized: false,
});
const quarantineResult = (reason,quarantineId=null) => ({
  quarantined:reason==="quarantined" || reason==="replayed", reason, quarantineId,
  provenanceVerified:false, publicationVerified:false, activationAuthorized:false,
});
const exactlyOne = write => write.changes === 1 || write.changes === 1n;
const sameFields = (row,expected) => Boolean(row && Object.entries(expected).every(([k,v])=>row[k]===v));

/**
 * Only the caller's trusted, separately loaded verification expectation is
 * accepted here. Raw callback bytes have already been authenticated upstream;
 * these digest checks do not authenticate the scanner or storage channel.
 */
export function consumeAcquisitionForRehearsal(args={}) {
  return consumeFixture(args,false);
}

/**
 * Future transaction shape, offline only. Consume and quarantine together so
 * an object-pointer failure cannot irreversibly burn the acquisition receipt.
 * No app report, terminal job or publication manifest write occurs here.
 */
export function quarantineAcquisitionForRehearsal(args={}) {
  return consumeFixture(args,true);
}

function consumeFixture({ db, input, artifactReadback, registryIntegrityReadback, callbackReadback,
  contentEncoding, storageReadback } = {}, quarantine) {
  let began = false;
  const finish = quarantine ? quarantineResult : result;
  try {
    const expectation = structuredClone(input);
    const verification = rehearseIndependentAcquisition(expectation);
    if (!verification.matched) return finish(verification.reason);
    const receipt = JSON.parse(expectation.envelope.payload);
    const binding = receipt.binding;

    if (!validBytes(artifactReadback, MAX_FIXTURE_BYTES) ||
        artifactReadback.byteLength !== binding.artifact_bytes || sha256(artifactReadback) !== binding.artifact_sha256)
      return finish("artifact-readback-mismatch");
    if (!validBytes(registryIntegrityReadback, MAX_INTEGRITY_BYTES) ||
        sha256(registryIntegrityReadback) !== receipt.registry_integrity_sha256)
      return finish("integrity-readback-mismatch");
    if (!validBytes(callbackReadback, MAX_FIXTURE_BYTES)) return finish("callback-readback-mismatch");
    // Pin one exact callback byte snapshot for both the digest and projection.
    const callbackBytes=Buffer.from(callbackReadback);
    if (sha256(callbackBytes) !== binding.callback_sha256) return finish("callback-readback-mismatch");

    const envelopeSha = sha256(Buffer.from(JSON.stringify({payload:expectation.envelope.payload,signature:expectation.envelope.signature}), "utf8"));
    const a = binding.attempt, p = binding.provider_request;
    const attemptKey = [binding.scan_generation, binding.job_id, a.attempt_count];
    const foreignKeys = db.prepare("PRAGMA foreign_keys").get()?.foreign_keys;
    if (foreignKeys !== 1 && foreignKeys !== 1n) return finish("storage-unavailable");
    db.exec("BEGIN IMMEDIATE");
    began = true;
    const abort = reason => { db.exec("ROLLBACK"); began=false; return finish(reason); };
    const current = db.prepare(`SELECT j.scan_purpose FROM rehearsal_current_acquisition_claim c
      JOIN app_scan_jobs j ON j.id=c.job_id
      WHERE c.scan_generation=? AND c.job_id=? AND c.attempt_count=? AND c.runner_id=?
      AND c.github_run_id=? AND c.scanner_build=? AND c.registry=? AND c.extension_id=?
      AND c.version=? AND c.target_platform=? AND c.claimed_at=?`)
      .get(...attemptKey, a.runner_id, a.github_run_id, a.scanner_build,
        p.registry, p.extension_id, p.version, p.target_platform, expectation.claimedAt);
    if (!current) return abort("claim-mismatch");

    const plan=quarantine ? deriveQuarantineProjection({receipt,callbackBytes,contentEncoding,
      scanPurpose:current.scan_purpose,readback:storageReadback}) : null;
    if (plan && !plan.ok) return abort(plan.reason);
    if (plan && !db.prepare("SELECT 1 FROM rehearsal_report_storage_scope WHERE singleton=1 AND scan_generation=? AND storage_generation=?")
      .get(binding.scan_generation,plan.projection.storage_generation)) return abort("storage-generation-mismatch");

    const prior = db.prepare(`SELECT evidence_id,envelope_sha256,scan_generation,job_id,attempt_count FROM rehearsal_acquisition_consumption
      WHERE evidence_id=? OR envelope_sha256=? OR (scan_generation=? AND job_id=? AND attempt_count=?)`)
      .all(receipt.evidence_id, envelopeSha, ...attemptKey);
    if (prior.length) {
      // The legacy standalone consumption rehearsal remains one-use. Only an
      // exact previously quarantined pair may acknowledge a lost response.
      if (plan && prior.length===1 && sameFields(prior[0],{evidence_id:receipt.evidence_id,envelope_sha256:envelopeSha,
        scan_generation:binding.scan_generation,job_id:binding.job_id,attempt_count:a.attempt_count})) {
        const existing=db.prepare("SELECT * FROM rehearsal_report_quarantine WHERE evidence_id=?").get(receipt.evidence_id);
        if (sameFields(existing,plan.projection)) {
          const rows=db.prepare("SELECT * FROM rehearsal_report_quarantine_preview WHERE quarantine_id=? ORDER BY ordinal").all(existing.quarantine_id);
          if (rows.length===plan.previews.length && rows.every((row,i)=>sameFields(row,plan.previews[i]))) {
            db.exec("ROLLBACK"); began=false; return finish("replayed",existing.quarantine_id);
          }
        }
      }
      return abort("already-consumed");
    }
    const insert = db.prepare(`INSERT INTO rehearsal_acquisition_consumption
      (evidence_id,envelope_sha256,scan_generation,job_id,attempt_count,authority_id,
       authority_key_sha256,listing_id,callback_sha256,artifact_sha256,artifact_bytes,registry_integrity_sha256,consumed_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(receipt.evidence_id,envelopeSha,...attemptKey,receipt.authority_id,receipt.key_sha256,binding.listing_id,
        binding.callback_sha256,binding.artifact_sha256,binding.artifact_bytes,
        receipt.registry_integrity_sha256,expectation.now);
    if (!exactlyOne(insert)) throw new Error("receipt insert count");
    let quarantineId=null;
    if (plan) {
      quarantineId=randomUUID();
      const q=plan.projection;
      const row=db.prepare(`INSERT INTO rehearsal_report_quarantine
        (quarantine_id,evidence_id,scan_generation,storage_generation,job_id,attempt_count,registry,extension_id,version,
         target_platform,scan_purpose,artifact_sha256,callback_sha256,report_payload_sha256,report_payload_bytes,preview_count,created_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(quarantineId,q.evidence_id,q.scan_generation,q.storage_generation,q.job_id,q.attempt_count,q.registry,q.extension_id,q.version,
          q.target_platform,q.scan_purpose,q.artifact_sha256,q.callback_sha256,q.report_payload_sha256,q.report_payload_bytes,q.preview_count,expectation.now);
      if (!exactlyOne(row)) throw new Error("quarantine insert count");
      for (const preview of plan.previews) {
        const written=db.prepare(`INSERT INTO rehearsal_report_quarantine_preview
          (quarantine_id,ordinal,path,content_sha256,object_payload_sha256,object_payload_bytes,truncated) VALUES(?,?,?,?,?,?,?)`)
          .run(quarantineId,preview.ordinal,preview.path,preview.content_sha256,preview.object_payload_sha256,preview.object_payload_bytes,preview.truncated);
        if (!exactlyOne(written)) throw new Error("preview insert count");
      }
    }
    db.exec("COMMIT"); began = false;
    return plan ? finish("quarantined",quarantineId) : finish("consumed");
  } catch {
    if (began) {
      try { db.exec("ROLLBACK"); } catch { /* unavailable fixture: never claim a success */ }
    }
    return finish("storage-unavailable");
  }
}
