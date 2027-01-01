import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ACQUISITION_DOMAIN } from "./independent-acquisition-rehearsal.mjs";
import { consumeAcquisitionForRehearsal, quarantineAcquisitionForRehearsal } from "./acquisition-consumption-rehearsal.mjs";
import { compactCloudflareBundle } from "./report-compaction-v1.mjs";

const iso=minute=>new Date(Date.UTC(2027,0,1,12,minute)).toISOString();
const sha=bytes=>createHash("sha256").update(bytes).digest("hex");
const id=n=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const generation=id(1),job1=id(2),job2=id(3),storage=id(4),otherStorage=id(5),otherGeneration=id(6);
const build="a".repeat(40);
let db;
beforeEach(()=>{
  db=new DatabaseSync(":memory:");db.exec("PRAGMA foreign_keys=ON");
  for(const path of ["../d1/migrations/0003_private_guardrails.sql",
    "../d1/fresh-scan-generation/provider-job-identity-rehearsal.sql",
    "../d1/fresh-scan-generation/acquisition-consumption-rehearsal.sql",
    "../d1/fresh-scan-generation/report-quarantine-rehearsal.sql"]) db.exec(readFileSync(new URL(path,import.meta.url),"utf8"));
  db.prepare("INSERT INTO rehearsal_acquisition_scope VALUES(1,?)").run(generation);
  db.prepare("INSERT INTO rehearsal_report_storage_scope VALUES(1,?,?)").run(generation,storage);
});
afterEach(()=>db.close());

function fixture({job=job1,registry="vs-marketplace",platform="linux-x64",purpose="public_intelligence",encoding="identity",evidenceId="fixture-receipt"}={}) {
  const provider_request={extension_id:"publisher.extension",version:"1.0.0",registry,target_platform:platform};
  const attempt={attempt_count:2,runner_id:"runner-a",github_run_id:3,scanner_build:build};
  db.prepare("INSERT INTO app_scan_jobs(id,extension_id,version,scan_purpose,expected_scanner_build,target_platform,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)")
    .run(job,provider_request.extension_id,provider_request.version,purpose,build,platform,iso(0),iso(0));
  db.prepare("INSERT INTO app_fresh_scan_job_identity(job_id,registry,extension_id,version,target_platform,scanner_build,scan_purpose) VALUES(?,?,?,?,?,?,?)")
    .run(job,registry,provider_request.extension_id,provider_request.version,platform,build,purpose);
  db.prepare("UPDATE app_scan_jobs SET status='running',attempt_count=2,github_run_id=3,runner_id='runner-a',started_at=? WHERE id=?").run(iso(0),job);
  db.prepare("INSERT INTO rehearsal_acquisition_claim VALUES(?,?,?,?,?,?,?,?,?,?,?)")
    .run(generation,job,2,"runner-a",3,build,registry,provider_request.extension_id,provider_request.version,platform,iso(1));
  const artifact=Buffer.from("synthetic package bytes"),integrity=Buffer.from("separate synthetic acquisition evidence");
  const bundle={metadata:{schema_version:"2.3",profile:"deep",scanner_version:"engine-1",scanner_build:build,
    ruleset_version:"rules-1",policy_version:"3.0.0",intelligence_snapshot:{
      dynamic_sandbox:{status:"executed",execution:"controlled-bubblewrap",runtime_policy:"capability-gated-v1",
        executed:true,external_syscall_trace:false,external_syscall_trace_available:true},
      extension_advisories:{status:"completed",snapshot_version:"2026-09-22.1",sha256:"e".repeat(64)},
      registry:{sha256:"c".repeat(64),payload:{findings:[],errors:[]}}}},
    extensions:[{extension_id:provider_request.extension_id,version:"1.0.0",source:registry,score_schema_version:"2",
      analysis_status:"complete",decision:"allow",artifact_identity:{...provider_request,sha256:sha(artifact),original_registry_artifact:false},
      analysis_coverage:{status:"complete",executable_file_coverage_percent:100,required_providers_complete:true,providers:{
        dynamic_sandbox:{status:"not-applicable",execution:"policy-gated",executed:false,required:false,policy:"capability-gated-v1",external_syscall_trace:false},
        extension_advisories:{status:"completed",required:true,snapshot_version:"2026-09-22.1",sha256:"e".repeat(64)}}},
      artifact_inventory:{source_previews:[{path:"src/a.js",content:"a();\n"},{path:"src/b.js",content:"b();\n",truncated:true}]},
      findings:[{title:"fixture finding",evidence:"raw evidence removed"}]}]};
  const payload={job_id:job,scan_generation:generation,scan_attempt:attempt,provider_request,bundle};
  const keys=generateKeyPairSync("ed25519");
  const key_sha256=sha(keys.publicKey.export({type:"spki",format:"der"}));
  const authority={authority_id:"fixture-independent-authority",scanner_principal:"fixture-scanner",registry,
    public_key_pem:keys.publicKey.export({type:"spki",format:"pem"}),key_sha256,not_before:iso(0),not_after:iso(30),revoked:false};
  const binding={scan_generation:generation,job_id:job,provider_request:structuredClone(provider_request),listing_id:"fixture-listing",
    attempt:structuredClone(attempt),callback_sha256:"0".repeat(64),artifact_sha256:sha(artifact),artifact_bytes:artifact.length};
  const receipt={schema_version:1,method:"independent-exact-registry-download-sha256",evidence_id:evidenceId,
    authority_id:authority.authority_id,key_sha256,binding:structuredClone(binding),registry_integrity_sha256:sha(integrity),
    observed_at:iso(2),issued_at:iso(3),expires_at:iso(10)};
  const args={db,input:{binding,claimedAt:iso(1),authority,envelope:null,now:iso(4)},
    artifactReadback:artifact,registryIntegrityReadback:integrity,callbackReadback:null,contentEncoding:encoding,storageReadback:null};
  function reseal(raw=JSON.stringify(payload)) {
    const callback=Buffer.from(raw,"utf8");
    args.callbackReadback=encoding==="gzip"?gzipSync(callback):callback;
    binding.callback_sha256=sha(args.callbackReadback);
    receipt.binding=structuredClone(binding);
    const wire=JSON.stringify(receipt);
    args.input.envelope={payload:wire,signature:sign(null,Buffer.from(ACQUISITION_DOMAIN+wire),keys.privateKey).toString("hex")};
    const c=compactCloudflareBundle(payload.bundle,purpose);
    args.storageReadback={storage_generation:storage,report:Buffer.from(JSON.stringify(c.bundle),"utf8"),
      previews:c.previews.map(p=>({path:p.path,bytes:Buffer.from(JSON.stringify(p.content),"utf8")}))};
  }
  reseal();
  return {args,payload,receipt,reseal};
}
const tables=()=>({
  claims:db.prepare("SELECT * FROM rehearsal_acquisition_claim ORDER BY job_id,attempt_count").all(),
  receipts:db.prepare("SELECT * FROM rehearsal_acquisition_consumption ORDER BY evidence_id").all(),
  quarantines:db.prepare("SELECT * FROM rehearsal_report_quarantine ORDER BY evidence_id").all(),
  previews:db.prepare("SELECT * FROM rehearsal_report_quarantine_preview ORDER BY quarantine_id,ordinal").all(),
  product:product()
});
function product(){return {
  jobs:db.prepare("SELECT * FROM app_scan_jobs ORDER BY id").all(),
  reports:db.prepare("SELECT * FROM app_scan_reports ORDER BY scan_id").all(),
  events:db.prepare("SELECT * FROM app_scan_job_events ORDER BY id").all(),
  sidecars:db.prepare("SELECT * FROM app_fresh_scan_job_identity ORDER BY job_id").all()
};}
const flags={provenanceVerified:false,publicationVerified:false,activationAuthorized:false};
function reject(args,reason) {
  const before=tables();
  expect(quarantineAcquisitionForRehearsal(args)).toEqual({quarantined:false,reason,quarantineId:null,...flags});
  expect(tables()).toEqual(before);
}
describe("inactive atomic report quarantine projection",()=>{
  it.each([["vs-marketplace","linux-x64","identity","public_intelligence"],["openvsx","universal","gzip","benchmark"]])(
    "atomically binds actual compacted report and both preview readbacks, never publishes (%s)",(registry,platform,encoding,purpose)=>{
    const {args,receipt}=fixture({registry,platform,encoding,purpose});
    const before=product();
    const outcome=quarantineAcquisitionForRehearsal(args);
    expect(outcome).toMatchObject({quarantined:true,reason:"quarantined",...flags});
    const t=tables(),q=t.quarantines[0];
    expect(t.receipts).toHaveLength(1);expect(t.quarantines).toHaveLength(1);
    expect(q).toMatchObject({quarantine_id:outcome.quarantineId,evidence_id:receipt.evidence_id,scan_generation:generation,
      storage_generation:storage,job_id:job1,attempt_count:2,registry,extension_id:"publisher.extension",version:"1.0.0",
      target_platform:platform,scan_purpose:purpose,artifact_sha256:receipt.binding.artifact_sha256,
      callback_sha256:receipt.binding.callback_sha256,report_payload_sha256:sha(args.storageReadback.report),
      report_payload_bytes:args.storageReadback.report.length,preview_count:2});
    expect(t.previews.map(p=>({path:p.path,object_payload_sha256:p.object_payload_sha256,truncated:p.truncated})))
      .toEqual(args.storageReadback.previews.map((p,i)=>({path:p.path,object_payload_sha256:sha(p.bytes),truncated:i===1?1:0})));
    expect(product()).toEqual(before);
    expect(quarantineAcquisitionForRehearsal(args)).toEqual({quarantined:true,reason:"replayed",quarantineId:outcome.quarantineId,...flags});
    expect(tables()).toEqual(t);
  });
  it("accepts only the canonical extension ID as the preserved object-form report key",()=>{
    const {args,payload,reseal}=fixture();
    const detail=payload.bundle.extensions[0];
    payload.bundle.extensions={"other.extension":detail};reseal();
    reject(args,"report-identity-mismatch");
    payload.bundle.extensions={"Publisher.Extension":detail};reseal();
    reject(args,"report-identity-mismatch");
    payload.bundle.extensions={"publisher.extension":detail};reseal();
    expect(quarantineAcquisitionForRehearsal(args)).toMatchObject({quarantined:true,...flags});
    expect(product().reports).toEqual([]);
  });
  it.each([["registry","openvsx"],["target_platform","darwin-arm64"]])("rejects mismatched outer declared %s", (key,value)=>{
    const {args,payload,reseal}=fixture();
    payload.bundle.extensions[0][key]=value;reseal();
    reject(args,"report-identity-mismatch");
  });
  it("keeps a signed self-asserted original flag quarantined",()=>{
    const {args,payload,reseal}=fixture();
    payload.bundle.extensions[0].artifact_identity.original_registry_artifact=true;reseal();
    expect(quarantineAcquisitionForRehearsal(args)).toMatchObject({quarantined:true,...flags});
    expect(product().reports).toEqual([]);expect(product().jobs[0].status).toBe("running");
  });
  it("requires exact current signature, expiry and raw byte hashes",()=>{
    const {args}=fixture();
    reject({...args,input:{...args.input,envelope:{...args.input.envelope,signature:"0".repeat(128)}}},"invalid-signature");
    reject({...args,input:{...args.input,now:iso(10)}},"stale-evidence");
    reject({...args,callbackReadback:Buffer.from("wrong")},"callback-readback-mismatch");
    reject({...args,artifactReadback:Buffer.from("wrong")},"artifact-readback-mismatch");
    reject({...args,registryIntegrityReadback:Buffer.from("wrong")},"integrity-readback-mismatch");
  });
  it.each(["job_id","scan_generation","provider_request","scan_attempt"])("rejects signed but differently embedded %s",(field)=>{
    const {args,payload,reseal}=fixture();
    if(field==="job_id") payload.job_id=job2;
    else if(field==="scan_generation") payload.scan_generation=otherGeneration;
    else if(field==="provider_request") payload.provider_request={...payload.provider_request,target_platform:"win32-x64"};
    else payload.scan_attempt={...payload.scan_attempt,attempt_count:3};
    reseal();reject(args,"callback-binding-mismatch");
  });
  it.each(["registry","target_platform","extension_id","version","sha256"])("rejects a signed callback with mismatching native report %s",(field)=>{
    const {args,payload,reseal}=fixture();
    payload.bundle.extensions[0].artifact_identity[field]="other";
    reseal();reject(args,"report-identity-mismatch");
  });
  it("reuses the canonical gate rather than treating byte equality as sufficient",()=>{
    const {args,payload,reseal}=fixture();
    payload.bundle.extensions[0].analysis_coverage.executable_file_coverage_percent=99;
    reseal();reject(args,"canonical-report-rejected");
  });
  it("refuses duplicate JSON aliases, unsupported encoding, and failure callback",()=>{
    const {args,payload,reseal}=fixture();
    reseal(JSON.stringify(payload).replace('"job_id":','"job_id":"duplicate","job_id":'));
    reject(args,"callback-payload-invalid");
    reseal();reject({...args,contentEncoding:"unknown"},"callback-readback-mismatch");
    payload.error="failed";reseal();reject(args,"callback-binding-mismatch");
  });
  it("rejects report and preview substitutions before consuming the receipt",()=>{
    const {args}=fixture();
    reject({...args,storageReadback:{...args.storageReadback,report:Buffer.from("wrong")}},"report-readback-mismatch");
    reject({...args,storageReadback:{...args.storageReadback,previews:args.storageReadback.previews.slice(0,1)}},"report-readback-mismatch");
    reject({...args,storageReadback:{...args.storageReadback,previews:[...args.storageReadback.previews].reverse()}},"preview-readback-mismatch");
    const previews=args.storageReadback.previews.map(p=>({...p}));previews[1].bytes=Buffer.from('"wrong"');
    reject({...args,storageReadback:{...args.storageReadback,previews}},"preview-readback-mismatch");
  });
  it("refuses cross-storage-generation and cross-scan-generation reuse, no fallback",()=>{
    const {args,payload,reseal}=fixture();
    reject({...args,storageReadback:{...args.storageReadback,storage_generation:otherStorage}},"storage-generation-mismatch");
    args.input.binding.scan_generation=otherGeneration;payload.scan_generation=otherGeneration;reseal();
    reject(args,"claim-mismatch");
  });
  it("rolls back ledger and every quarantine pointer if the last preview write fails; exact retry succeeds",()=>{
    const {args}=fixture();
    db.exec("CREATE TRIGGER test_preview_fail AFTER INSERT ON rehearsal_report_quarantine_preview WHEN NEW.ordinal=1 BEGIN SELECT RAISE(ABORT,'fixture failure'); END");
    reject(args,"storage-unavailable");
    db.exec("DROP TRIGGER test_preview_fail");
    expect(quarantineAcquisitionForRehearsal(args)).toMatchObject({quarantined:true,...flags});
    expect(tables().receipts).toHaveLength(1);expect(tables().previews).toHaveLength(2);
  });
  it("does not attach a report after standalone receipt consumption",()=>{
    const {args}=fixture();
    expect(consumeAcquisitionForRehearsal(args)).toMatchObject({consumed:true});
    reject(args,"already-consumed");
  });
  it("rejects a differing receipt for the same attempt, and reused evidence ID on a different provider job",()=>{
    const {args,receipt,reseal}=fixture();expect(quarantineAcquisitionForRehearsal(args).quarantined).toBe(true);
    receipt.evidence_id="changed";reseal();reject(args,"already-consumed");
    const second=fixture({job:job2,registry:"openvsx",platform:"universal"});reject(second.args,"already-consumed");
  });
  it("requires a current attempt even for exact retries, and cannot alter scope or pointer rows",()=>{
    const {args}=fixture();expect(quarantineAcquisitionForRehearsal(args).quarantined).toBe(true);
    const before=tables();
    for(const statement of ["UPDATE rehearsal_report_storage_scope SET storage_generation='other'",
      "INSERT OR REPLACE INTO rehearsal_report_storage_scope SELECT * FROM rehearsal_report_storage_scope",
      "UPDATE rehearsal_report_quarantine SET report_payload_sha256='changed'",
      "INSERT OR REPLACE INTO rehearsal_report_quarantine SELECT * FROM rehearsal_report_quarantine",
      "DELETE FROM rehearsal_report_quarantine","UPDATE rehearsal_report_quarantine_preview SET path='other'",
      "INSERT OR REPLACE INTO rehearsal_report_quarantine_preview SELECT * FROM rehearsal_report_quarantine_preview",
      "DELETE FROM rehearsal_report_quarantine_preview"]) expect(()=>db.exec(statement)).toThrow();
    expect(tables()).toEqual(before);
    db.prepare("UPDATE app_scan_jobs SET attempt_count=3 WHERE id=?").run(job1);
    reject(args,"claim-mismatch");
  });
});
