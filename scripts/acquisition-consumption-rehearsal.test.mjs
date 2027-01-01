import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ACQUISITION_DOMAIN } from "./independent-acquisition-rehearsal.mjs";
import { consumeAcquisitionForRehearsal } from "./acquisition-consumption-rehearsal.mjs";

const iso = minute => new Date(Date.UTC(2027,0,1,12,minute)).toISOString();
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const generation = "00000000-0000-4000-8000-000000000001";
const job1 = "00000000-0000-4000-8000-000000000002";
const job2 = "00000000-0000-4000-8000-000000000003";
const otherGeneration = "00000000-0000-4000-8000-000000000004";
const build = "a".repeat(40);
let db;
beforeEach(() => {
  db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys=ON");
  for (const file of ["../d1/migrations/0003_private_guardrails.sql", "../d1/fresh-scan-generation/provider-job-identity-rehearsal.sql",
    "../d1/fresh-scan-generation/acquisition-consumption-rehearsal.sql"])
    db.exec(readFileSync(new URL(file, import.meta.url), "utf8"));
  db.prepare("INSERT INTO rehearsal_acquisition_scope VALUES(1,?)").run(generation);
});
afterEach(() => db.close());

function addJob(jobId, registry, platform, { sidecar = true } = {}) {
  db.prepare("INSERT INTO app_scan_jobs(id,extension_id,version,scan_purpose,expected_scanner_build,target_platform,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)")
    .run(jobId,"fixture.publisher","1.0.0","public_intelligence",build,platform,iso(0),iso(0));
  if (sidecar) db.prepare("INSERT INTO app_fresh_scan_job_identity(job_id,registry,extension_id,version,target_platform,scanner_build,scan_purpose) VALUES(?,?,?,?,?,?,?)")
    .run(jobId,registry,"fixture.publisher","1.0.0",platform,build,"public_intelligence");
  // started_at is deliberately older than the immutable second-attempt claim.
  db.prepare("UPDATE app_scan_jobs SET status='running',attempt_count=2,github_run_id=3,runner_id='runner-a',started_at=? WHERE id=?")
    .run(iso(0),jobId);
}
function claim(jobId, registry, platform, claimedAt = iso(1), count=2, scope=generation) {
  db.prepare("INSERT INTO rehearsal_acquisition_claim VALUES(?,?,?,?,?,?,?,?,?,?,?)")
    .run(scope,jobId,count,"runner-a",3,build,registry,"fixture.publisher","1.0.0",platform,claimedAt);
}
function fixture({jobId=job1,registry="vs-marketplace",platform="linux-x64",evidenceId="receipt-a",
  add=true,withClaim=true,scope=generation,claimedAt=iso(1)}={}) {
  if (add) addJob(jobId,registry,platform);
  if (withClaim) claim(jobId,registry,platform);
  const keys = generateKeyPairSync("ed25519");
  const key_sha256 = digest(keys.publicKey.export({type:"spki",format:"der"}));
  const artifact = Buffer.from("fixture archive, not a network download");
  const integrity = Buffer.from("fixture independent integrity record");
  const callback = Buffer.from("fixture authenticated callback");
  const binding = {scan_generation:scope,job_id:jobId,provider_request:{
    extension_id:"fixture.publisher",version:"1.0.0",registry,target_platform:platform},
    listing_id:"fixture-listing",attempt:{attempt_count:2,runner_id:"runner-a",github_run_id:3,scanner_build:build},
    callback_sha256:digest(callback),artifact_sha256:digest(artifact),artifact_bytes:artifact.length};
  const authority = {authority_id:"independent-verifier",scanner_principal:"scanner-service",registry,
    public_key_pem:keys.publicKey.export({type:"spki",format:"pem"}),key_sha256,not_before:iso(0),not_after:iso(30),revoked:false};
  const receipt = {schema_version:1,method:"independent-exact-registry-download-sha256",evidence_id:evidenceId,
    authority_id:authority.authority_id,key_sha256,binding:structuredClone(binding),registry_integrity_sha256:digest(integrity),
    observed_at:iso(2),issued_at:iso(3),expires_at:iso(10)};
  const envelope = () => {
    const payload = JSON.stringify(receipt);
    return {payload,signature:sign(null,Buffer.from(ACQUISITION_DOMAIN+payload),keys.privateKey).toString("hex")};
  };
  const args = {db,input:{binding,claimedAt,authority,envelope:envelope(),now:iso(4)},
    artifactReadback:artifact,registryIntegrityReadback:integrity,callbackReadback:callback};
  return {args,receipt,envelope};
}
const rows = () => db.prepare("SELECT * FROM rehearsal_acquisition_consumption ORDER BY evidence_id").all();
const product = () => ({
  jobs:db.prepare("SELECT * FROM app_scan_jobs ORDER BY id").all(),
  reports:db.prepare("SELECT * FROM app_scan_reports ORDER BY scan_id").all(),
  sidecars:db.prepare("SELECT * FROM app_fresh_scan_job_identity ORDER BY job_id").all(),
  events:db.prepare("SELECT * FROM app_scan_job_events ORDER BY id").all()
});
const assertResult = (got,reason) => expect(got).toEqual({consumed:reason==="consumed",reason,provenanceVerified:false,activationAuthorized:false});
function rejected(args,reason) {
  const before = {rows: rows(), product:product()};
  assertResult(consumeAcquisitionForRehearsal(args),reason);
  expect(rows()).toEqual(before.rows);
  expect(product()).toEqual(before.product);
}

describe("inactive one-use acquisition receipt and digest readback", () => {
  it.each([["vs-marketplace","linux-x64"],["openvsx","universal"]])("consumes an exact synthetic receipt for %s without product mutation", (registry,platform)=>{
    const {args,receipt}=fixture({registry,platform});
    const before=product();
    assertResult(consumeAcquisitionForRehearsal(args),"consumed");
    expect(rows()).toEqual([{
      evidence_id:receipt.evidence_id,envelope_sha256:digest(Buffer.from(JSON.stringify(args.input.envelope),"utf8")),
      scan_generation:generation,job_id:job1,attempt_count:2,authority_id:receipt.authority_id,
      authority_key_sha256:receipt.key_sha256,listing_id:receipt.binding.listing_id,
      callback_sha256:receipt.binding.callback_sha256,artifact_sha256:receipt.binding.artifact_sha256,
      artifact_bytes:receipt.binding.artifact_bytes,registry_integrity_sha256:receipt.registry_integrity_sha256,consumed_at:iso(4)
    }]);
    expect(product()).toEqual(before);
    rejected(args,"already-consumed");
    rejected({...args,input:{...args.input,envelope:{signature:args.input.envelope.signature,payload:args.input.envelope.payload}}},"already-consumed");
  });
  it("rejects a different independently signed receipt for the same attempt",()=>{
    const {args,receipt,envelope}=fixture();
    assertResult(consumeAcquisitionForRehearsal(args),"consumed");
    receipt.evidence_id="receipt-b"; args.input.envelope=envelope();
    rejected(args,"already-consumed");
  });
  it("rejects evidence-ID reuse on another valid provider job and permits a distinct ID",()=>{
    const {args}=fixture(); assertResult(consumeAcquisitionForRehearsal(args),"consumed");
    const second=fixture({jobId:job2,registry:"openvsx",platform:"universal"});
    rejected(second.args,"already-consumed");
    second.receipt.evidence_id="receipt-b";second.args.input.envelope=second.envelope();
    assertResult(consumeAcquisitionForRehearsal(second.args),"consumed");
    expect(rows()).toHaveLength(2);
  });
  it.each([
    ["artifactReadback",Buffer.from("fixture archive, not a network downloaD"),"artifact-readback-mismatch"],
    ["artifactReadback",Buffer.from("short"),"artifact-readback-mismatch"],
    ["artifactReadback",null,"artifact-readback-mismatch"],
    ["registryIntegrityReadback",Buffer.from("other integrity"),"integrity-readback-mismatch"],
    ["registryIntegrityReadback",Buffer.alloc(65537),"integrity-readback-mismatch"],
    ["callbackReadback",Buffer.from("other callback"),"callback-readback-mismatch"],
    ["callbackReadback","fixture authenticated callback","callback-readback-mismatch"]
  ])("fails closed on mismatched or invalid %s", (field,value,reason)=>{
    const {args}=fixture();rejected({...args,[field]:value},reason);
  });
  it("re-verifies signature and expiry rather than trusting a prior match flag",()=>{
    const {args}=fixture();
    rejected({...args,input:{...args.input,envelope:{...args.input.envelope,signature:"0".repeat(128)}}},"invalid-signature");
    rejected({...args,input:{...args.input,now:iso(10)}},"stale-evidence");
    rejected({...args,input:{...args.input,authority:{...args.input.authority,revoked:true}}},"untrusted-authority");
  });
  it("requires the persistent generation and exact per-attempt timestamp, not started_at",()=>{
    const {args}=fixture({scope:otherGeneration});
    rejected(args,"claim-mismatch");
    const second=fixture({add:false,withClaim:false,claimedAt:iso(0)});
    rejected(second.args,"claim-mismatch");
    second.args.input.claimedAt=iso(1);
    assertResult(consumeAcquisitionForRehearsal(second.args),"consumed");
  });
  it("rejects absent claim, orphan sidecar, and nonrunning or replaced attempt",()=>{
    const {args}=fixture({withClaim:false});rejected(args,"claim-mismatch");
    claim(job1,"vs-marketplace","linux-x64");
    db.prepare("UPDATE app_scan_jobs SET status='failed' WHERE id=?").run(job1);
    rejected(args,"claim-mismatch");
    db.prepare("UPDATE app_scan_jobs SET status='running',attempt_count=3 WHERE id=?").run(job1);
    rejected(args,"claim-mismatch");
    addJob(job2,"openvsx","universal",{sidecar:false});
    expect(()=>claim(job2,"openvsx","universal")).toThrow(/claim mismatch/);
  });
  it("rejects an unconsumed old receipt even if parent state rewinds after a newer recorded claim",()=>{
    const {args}=fixture();
    db.prepare("UPDATE app_scan_jobs SET attempt_count=3 WHERE id=?").run(job1);
    claim(job1,"vs-marketplace","linux-x64",iso(3),3);
    db.prepare("UPDATE app_scan_jobs SET attempt_count=2 WHERE id=?").run(job1);
    rejected(args,"claim-mismatch");
  });
  it("fails closed if foreign-key enforcement is disabled",()=>{
    const {args}=fixture();
    db.exec("PRAGMA foreign_keys=OFF");
    rejected(args,"storage-unavailable");
  });
  it("refuses an already stored report even if the job still appears running",()=>{
    const {args}=fixture();
    db.prepare("INSERT INTO app_scan_reports VALUES(?,?,?,?,?,?,?)").run("existing",job1,"fixture.publisher","1.0.0",args.input.binding.artifact_sha256,"{}",iso(3));
    rejected(args,"claim-mismatch");
  });
  it("rolls back a failing insert and leaves a valid retry available",()=>{
    const {args}=fixture();
    db.exec("CREATE TRIGGER fixture_fail AFTER INSERT ON rehearsal_acquisition_consumption BEGIN SELECT RAISE(ABORT,'fixture failure'); END");
    rejected(args,"storage-unavailable");
    db.exec("DROP TRIGGER fixture_fail");
    assertResult(consumeAcquisitionForRehearsal(args),"consumed");
  });
  it("never rolls back a transaction it could not begin",()=>{
    const {args}=fixture();
    db.exec("BEGIN IMMEDIATE");
    db.prepare("UPDATE app_scan_jobs SET updated_at=? WHERE id=?").run(iso(4),job1);
    assertResult(consumeAcquisitionForRehearsal(args),"storage-unavailable");
    expect(db.prepare("SELECT updated_at FROM app_scan_jobs WHERE id=?").get(job1).updated_at).toBe(iso(4));
    db.exec("ROLLBACK");
    expect(rows()).toHaveLength(0);
  });
  it("keeps claim and receipt tombstones immutable, including REPLACE and parent deletion",()=>{
    const {args}=fixture();assertResult(consumeAcquisitionForRehearsal(args),"consumed");
    const before=rows();
    for(const statement of [
      "UPDATE rehearsal_acquisition_scope SET scan_generation='other'",
      "INSERT OR REPLACE INTO rehearsal_acquisition_scope SELECT * FROM rehearsal_acquisition_scope",
      "DELETE FROM rehearsal_acquisition_scope",
      "UPDATE rehearsal_acquisition_claim SET claimed_at='other'",
      "INSERT OR REPLACE INTO rehearsal_acquisition_claim SELECT * FROM rehearsal_acquisition_claim",
      "DELETE FROM rehearsal_acquisition_claim",
      "UPDATE rehearsal_acquisition_consumption SET evidence_id='other'",
      "INSERT OR REPLACE INTO rehearsal_acquisition_consumption SELECT * FROM rehearsal_acquisition_consumption",
      "DELETE FROM rehearsal_acquisition_consumption",
      "DELETE FROM app_scan_jobs"
    ]) expect(()=>db.exec(statement)).toThrow();
    expect(rows()).toEqual(before);
  });
});
