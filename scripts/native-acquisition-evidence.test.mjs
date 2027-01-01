import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { gzipSync } from "node:zlib";
import { describe, it } from "vitest";
import { verifyNativeAcquisitionEvidence } from "./native-acquisition-evidence.mjs";
import { MARKETPLACE_CAPTURE_DOMAIN, marketplaceRehearsalQuery, rehearseMarketplaceCapture } from "./marketplace-capture-rehearsal.mjs";
import { ACQUISITION_DOMAIN } from "./independent-acquisition-rehearsal.mjs";

const sha = bytes=>createHash("sha256").update(bytes).digest("hex");
const iso = minute=>new Date(Date.UTC(2027,0,1,12,minute)).toISOString();
const listing_id="11111111-1111-4111-8111-111111111111";
function fixture(platform="linux-x64", encoding="identity") {
  const provider_request={extension_id:"fixture.sample",version:"1.2.3",registry:"vs-marketplace",target_platform:platform};
  const attempt={attempt_count:2,runner_id:"runner-a",github_run_id:12,scanner_build:"a".repeat(40)};
  const claim={scan_generation:"00000000-0000-4000-8000-000000000001",job_id:"00000000-0000-4000-8000-000000000002",
    provider_request,attempt,claimed_at:iso(0)};
  const bytes=Buffer.from("synthetic, NOT a valid VSIX");
  const identity={extension_id:provider_request.extension_id,version:provider_request.version,sha256:sha(bytes),registry:"vs-marketplace",target_platform:platform,
    original_registry_artifact:true,preserved:true};
  const payload={job_id:claim.job_id,scan_generation:claim.scan_generation,scan_attempt:attempt,provider_request,
    bundle:{metadata:{scanner_build:attempt.scanner_build},extensions:[{artifact_identity:identity,source:"vs-marketplace"}]}};
  const {publicKey,privateKey}=generateKeyPairSync("ed25519");
  const key_sha256=sha(publicKey.export({type:"spki",format:"der"}));
  const authority={authority_id:"authority",scanner_principal:"scanner-service",registry:"vs-marketplace",
    public_key_pem:publicKey.export({type:"spki",format:"pem"}),key_sha256,not_before:iso(0),not_after:iso(30),revoked:false};
  function wire(raw=JSON.stringify(payload)) {
    const body=encoding==="gzip"?gzipSync(Buffer.from(raw)):Buffer.from(raw);
    return {wire_body:body,content_encoding:encoding,body_sha256:sha(body),scanner_principal:"scanner-service"};
  }
  const authenticatedCallback=wire();
  const query=marketplaceRehearsalQuery(provider_request);
  const fallback="https://fixture.gallery.vsassets.io/_apis/public/gallery/publisher/Fixture/extension/Sample/1.2.3/assetbyname";
  const asset="Microsoft.VisualStudio.Services.VSIXPackage";
  const url=fallback+"/"+asset+(platform==="universal"?"":"?targetPlatform="+platform);
  const metadata={results:[{extensions:[{extensionId:listing_id,extensionName:"Sample",
    publisher:{publisherId:"22222222-2222-4222-8222-222222222222",publisherName:"Fixture"},flags:"public",
    versions:[{version:"1.2.3",lastUpdated:"2026-12-30T12:00:00Z",fallbackAssetUri:fallback,
      files:[{assetType:asset,source:"https://untrusted.invalid/no"}],...(platform==="universal"?{}:{targetPlatform:platform})}]}]}]};
  function response(method,url,request_body,content_type,body,minute) {
    return {method,request_url:url,request_body,response_url:url,redirects:[],status:200,content_type,content_encoding:"identity",
      content_length:body.length,body,started_at:iso(minute),completed_at:iso(minute+1)};
  }
  const meta=minute=>response(query.method,query.url,query.body,"application/json",Buffer.from(JSON.stringify(metadata)),minute);
  const capture={before:meta(1),download:response("GET",url,null,"application/octet-stream",bytes,3),after:meta(5)};
  const result=rehearseMarketplaceCapture({providerRequest:provider_request,expectedArtifact:{artifact_sha256:sha(bytes),artifact_bytes:bytes.length},
    ...capture,claimedAt:iso(0),now:iso(8)});
  assert.equal(result.matched,true);
  const registryIntegrityReadback=Buffer.from(MARKETPLACE_CAPTURE_DOMAIN+JSON.stringify(result.integrityEvidence));
  const binding={scan_generation:claim.scan_generation,job_id:claim.job_id,provider_request:structuredClone(provider_request),
    listing_id,attempt:structuredClone(attempt),callback_sha256:authenticatedCallback.body_sha256,artifact_sha256:sha(bytes),artifact_bytes:bytes.length};
  const receipt={schema_version:1,method:"independent-exact-registry-download-sha256",evidence_id:"fixture-receipt",authority_id:authority.authority_id,
    key_sha256,binding,registry_integrity_sha256:result.registry_integrity_sha256,observed_at:iso(6),issued_at:iso(7),expires_at:iso(10)};
  const envelope=()=>{const payload=JSON.stringify(receipt);return {payload,signature:sign(null,Buffer.from(ACQUISITION_DOMAIN+payload),privateKey).toString("hex")};};
  const input={claim:structuredClone(claim),authenticatedCallback,authority,envelope:envelope(),capture,registryIntegrityReadback,now:iso(8)};
  return {input,receipt,envelope,payload,identity,wire,metadata,meta};
}
const check=(input,reason,receiptBound=false)=>assert.deepEqual(verifyNativeAcquisitionEvidence(input),{
  reason,receiptBound,provenanceVerified:false,activationAuthorized:false,consumableEvidence:null,
});
describe("inactive native provider capture to receipt adapter",()=>{
  for(const [platform,encoding] of [["linux-x64","identity"],["universal","identity"],["linux-x64","gzip"]]) {
    it("binds exact "+platform+" "+encoding+" callback and native receipt but rejects unverified provenance",()=>{
      const {input}=fixture(platform,encoding);check(input,"provider-provenance-unverified",true);
      // Neither valid receipt signature nor scanner's preserved/original flags make synthetic bytes consumable.
    });
  }
  it("explicitly rejects Open VSX even when the compatibility UUID matches Marketplace",()=>{
    const {input,receipt,envelope,payload,wire}=fixture("universal");
    const registry="openvsx";
    input.claim.provider_request.registry=registry;receipt.binding.provider_request.registry=registry;
    payload.provider_request.registry=registry;payload.bundle.extensions[0].artifact_identity.registry=registry;
    payload.bundle.extensions[0].source=registry;input.authenticatedCallback=wire();
    receipt.binding.callback_sha256=input.authenticatedCallback.body_sha256;
    input.authority.registry=registry;input.envelope=envelope();
    check(input,"openvsx-native-identity-unavailable");
  });
  for(const [field,value] of [["listing_id","33333333-3333-4333-8333-333333333333"],["artifact_bytes",100],
    ["artifact_sha256","e".repeat(64)],["callback_sha256","f".repeat(64)],
    ["job_id","00000000-0000-4000-8000-000000000003"]]) {
    it("rejects a validly signed receipt with unbound "+field,()=>{
      const {input,receipt,envelope}=fixture();receipt.binding[field]=value;input.envelope=envelope();
      check(input,"binding-mismatch");
    });
  }
  for(const [field,value] of [["registry_integrity_sha256","c".repeat(64)],["observed_at",iso(5)]]) {
    it("rejects signed but different capture "+field,()=>{
      const {input,receipt,envelope}=fixture();receipt[field]=value;input.envelope=envelope();
      check(input,"receipt-capture-mismatch");
    });
  }
  it("rejects missing, alternate, corrupt and unprefixed integrity readback",()=>{
    const {input}=fixture();
    for(const value of [null,Buffer.from("arbitrary"),input.registryIntegrityReadback.subarray(MARKETPLACE_CAPTURE_DOMAIN.length),
      Buffer.concat([input.registryIntegrityReadback,Buffer.from("\n")])]) {
      check({...input,registryIntegrityReadback:value},"integrity-readback-mismatch");
    }
  });
  it("rejects invalid signature despite matching capture",()=>{
    const {input}=fixture();input.envelope.signature="0".repeat(128);check(input,"invalid-signature");
  });
  it("rejects callback body/digest or principal mismatch",()=>{
    const {input}=fixture();
    input.authenticatedCallback.body_sha256="b".repeat(64);check(input,"callback-binding-mismatch");
    const g=fixture();g.input.authenticatedCallback.scanner_principal="other-scanner";check(g.input,"callback-binding-mismatch");
  });
  for(const [label,mutate] of [
    ["callback slot",p=>p.provider_request.target_platform="win32-x64"],
    ["stale attempt",p=>p.scan_attempt.attempt_count=3],
    ["callback job",p=>p.job_id="00000000-0000-4000-8000-000000000003"],
    ["callback generation",p=>p.scan_generation="00000000-0000-4000-8000-000000000003"],
    ["scanner build",p=>p.bundle.metadata.scanner_build="b".repeat(40)],
    ["extra extension",p=>p.bundle.extensions.push({})],
    ["detail identity",p=>p.bundle.extensions[0].extension_id="fixture.other"],
    ["conflicting digest",p=>p.bundle.extensions[0].artifact_sha256="b".repeat(64)],
    ["different registry",p=>p.bundle.extensions[0].artifact_identity.registry="openvsx"],
    ["missing identity registry",p=>delete p.bundle.extensions[0].artifact_identity.registry],
    ["different identity platform",p=>p.bundle.extensions[0].artifact_identity.target_platform="win32-x64"],
    ["missing identity platform",p=>delete p.bundle.extensions[0].artifact_identity.target_platform],
    ["conflicting outer platform",p=>p.bundle.extensions[0].target_platform="darwin-x64"],
    ["conflicting outer registry",p=>p.bundle.extensions[0].registry="openvsx"],
    ["conflicting map identity",p=>p.bundle.extensions={"fixture.other":p.bundle.extensions[0]}],
    ["noncanonical identity case",p=>p.bundle.extensions[0].artifact_identity.extension_id="Fixture.Sample"],
    ["noncanonical map key",p=>p.bundle.extensions={"Fixture.Sample":p.bundle.extensions[0]}],
    ["prepared report objects",p=>p.prepared_report_objects={}],
    ["self-asserted provenance",p=>p.provider_provenance_verified=true]
  ]) it("rejects authenticated callback with "+label,()=>{
    const {input,payload,wire,receipt,envelope}=fixture();mutate(payload);input.authenticatedCallback=wire();
    receipt.binding.callback_sha256=input.authenticatedCallback.body_sha256;input.envelope=envelope();
    check(input,"callback-binding-mismatch");
  });
  it("accepts exact map key only as structurally receipt-bound; no provenance",()=>{
    const {input,payload,wire,receipt,envelope}=fixture();
    payload.bundle.extensions={"fixture.sample":payload.bundle.extensions[0]};
    input.authenticatedCallback=wire();receipt.binding.callback_sha256=input.authenticatedCallback.body_sha256;input.envelope=envelope();
    check(input,"provider-provenance-unverified",true);
  });
  it("does not reinterpret legacy empty target platform as the explicit fresh universal slot",()=>{
    const {input,payload,wire,receipt,envelope}=fixture("universal");
    payload.bundle.extensions[0].artifact_identity.target_platform="";
    input.authenticatedCallback=wire();receipt.binding.callback_sha256=input.authenticatedCallback.body_sha256;input.envelope=envelope();
    check(input,"callback-binding-mismatch");
  });
  it("rejects duplicate authenticated JSON keys rather than using last-wins interpretation",()=>{
    const {input,payload,wire}=fixture();
    input.authenticatedCallback=wire(JSON.stringify(payload).replace('"job_id":','"job_id":"other","job_id":'));
    check(input,"invalid-native-evidence");
  });
  it("rejects synthetic capture presented with a generic verified flag",()=>{
    const {input}=fixture();input.capture.provenanceVerified=true;check(input,"invalid-provider-capture");
  });
  it("rejects raw artifact mismatch even when both callback and receipt agree on original bytes",()=>{
    const {input}=fixture();input.capture.download.body=Buffer.from(input.capture.download.body);
    input.capture.download.body[0]^=1;check(input,"artifact-mismatch");
  });
  it("rejects native listing swap between before and after even with a signed receipt",()=>{
    const {input,metadata,meta}=fixture();
    metadata.results[0].extensions[0].extensionId="33333333-3333-4333-8333-333333333333";
    input.capture.after=meta(5);check(input,"listing-slot-changed");
  });
});
