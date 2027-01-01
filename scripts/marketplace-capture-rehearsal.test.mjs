import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "vitest";
import { marketplaceRehearsalQuery, rehearseMarketplaceCapture } from "./marketplace-capture-rehearsal.mjs";

const VSIX="Microsoft.VisualStudio.Services.VSIXPackage";
const fixtureBytes=Buffer.from("synthetic bytes, NOT a valid VSIX");
const sha=v=>createHash("sha256").update(v).digest("hex");
const listing="11111111-1111-4111-8111-111111111111";
const pubId="22222222-2222-4222-8222-222222222222";
const fallback="https://fixture.gallery.vsassets.io/_apis/public/gallery/publisher/Fixture/extension/Sample/1.2.3/assetbyname";
const iso=minute=>new Date(Date.UTC(2027,0,1,12,minute)).toISOString();
function capture(method,url,request_body,body,content_type,minute) {
  return {method,request_url:url,request_body,response_url:url,redirects:[],status:200,content_type,
    content_encoding:"identity",content_length:body.length,body,started_at:iso(minute),completed_at:iso(minute+1)};
}
function fixture(platform="linux-x64") {
  const providerRequest={extension_id:"fixture.sample",version:"1.2.3",registry:"vs-marketplace",target_platform:platform};
  const query=marketplaceRehearsalQuery(providerRequest);
  const release={version:"1.2.3",lastUpdated:"2026-12-30T12:00:00.1234567Z",fallbackAssetUri:fallback,
    files:[{assetType:VSIX,source:"https://untrusted.invalid/not-used"}],
    ...(platform==="universal"?{}:{targetPlatform:platform})};
  const extension={extensionId:listing,extensionName:"Sample",publisher:{publisherId:pubId,publisherName:"Fixture"},
    flags:"validated, public",versions:[release]};
  const raw={results:[{extensions:[extension]}]};
  const metadata=(value=raw,minute=1)=>capture("POST",query.url,query.body,Buffer.from(JSON.stringify(value)),"application/json",minute);
  const url=fallback+"/"+VSIX+(platform==="universal"?"":"?targetPlatform="+platform);
  const download=capture("GET",url,null,fixtureBytes,"application/octet-stream",3);
  const input={providerRequest,expectedArtifact:{artifact_sha256:sha(fixtureBytes),artifact_bytes:fixtureBytes.length},
    before:metadata(),download,after:metadata(raw,5),claimedAt:iso(0),now:iso(7)};
  return {input,raw,metadata,extension,release,query,url};
}
function fail(input,reason) {
  assert.deepEqual(rehearseMarketplaceCapture(input),{matched:false,reason,integrityEvidence:null,
    registry_integrity_sha256:null,provenanceVerified:false,activationAuthorized:false});
}
describe("inactive exact Marketplace capture rehearsal",()=>{
  it("builds the exact public provider query with all version and asset flags",()=>{
    const {query}=fixture();
    assert.equal(query.method,"POST");
    assert.equal(query.url,"https://marketplace.visualstudio.com/_apis/public/gallery/extensionquery?api-version=7.1-preview.1");
    assert.deepEqual(JSON.parse(query.body),{filters:[{criteria:[{filterType:7,value:"fixture.sample"},
      {filterType:8,value:"Microsoft.VisualStudio.Code"}],pageNumber:1,pageSize:1,sortBy:0,sortOrder:0}],
      assetTypes:[],flags:131});
  });
  it("selects one exact platform and hashes actual bytes even if file source points elsewhere",()=>{
    const {input,raw,metadata,extension,release,url}=fixture();
    extension.versions.unshift({...release,version:"1.2.4"});
    extension.versions.push({...release,targetPlatform:"win32-x64"});
    input.before=metadata();input.after=metadata(raw,5);
    const result=rehearseMarketplaceCapture(input);
    assert.equal(result.matched,true);
    assert.equal(result.reason,"matched-capture");
    assert.equal(result.provenanceVerified,false);
    assert.equal(result.activationAuthorized,false);
    assert.equal(result.integrityEvidence.listing.listing_id,listing);
    assert.equal(result.integrityEvidence.listing.publisher_id,pubId);
    assert.equal(result.integrityEvidence.listing.download_url,url);
    assert.equal(result.integrityEvidence.artifact_sha256,sha(fixtureBytes));
    assert.equal(result.integrityEvidence.artifact_bytes,fixtureBytes.length);
    assert.equal(result.integrityEvidence.before_metadata_sha256,sha(Buffer.from(JSON.stringify(raw))));
    assert.equal(result.registry_integrity_sha256,sha("abscissa:offline-marketplace-capture:v1\n"+
      JSON.stringify(result.integrityEvidence)));
  });
  it("accepts a universal row with omitted or null target only",()=>{
    const {input,raw,release,metadata}=fixture("universal");
    assert.equal(rehearseMarketplaceCapture(input).matched,true);
    release.targetPlatform=null;input.after=metadata(raw,5);
    assert.equal(rehearseMarketplaceCapture(input).matched,true);
    release.targetPlatform="universal";input.after=metadata(raw,5);
    fail(input,"listing-slot-unresolved");
  });
  it("does not accept a bare name in lieu of a persistent Open VSX listing identity",()=>{
    const {input}=fixture("universal");input.providerRequest.registry="openvsx";
    assert.equal(marketplaceRehearsalQuery(input.providerRequest),null);
    fail(input,"openvsx-listing-identity-unresolved");
  });
  for (const [label,mutate] of [
    ["latest alias",r=>r.version="latest"],["path traversal",r=>r.extension_id="fixture.../sample"],
    ["trailing version newline",r=>r.version="1.2.3\n"],["unknown platform",r=>r.target_platform="auto"],
    ["original flag",r=>r.original_registry_artifact=true],["arbitrary provider",r=>r.registry="mirror"]
  ]) it("rejects invalid slot: "+label,()=>{const {input}=fixture();mutate(input.providerRequest);fail(input,"invalid-slot");});
  for (const [label,mutate] of [
    ["cross-provider URL",r=>r.request_url="https://open-vsx.org/vscode/gallery/extensionquery"],
    ["different query body",r=>r.request_body=r.request_body.replace("fixture.sample","fixture.other")],
    ["redirect chain",r=>r.redirects=["https://marketplace.visualstudio.com/redirect"]],
    ["response URL drift",r=>r.response_url+="&other=true"],["partial response",r=>r.status=206],
    ["encoded body",r=>r.content_encoding="gzip"],["body size mismatch",r=>r.content_length++],
    ["HTTP HTML error",r=>r.content_type="text/html"]
  ]) it("rejects metadata transport: "+label,()=>{const {input}=fixture();mutate(input.before);fail(input,"metadata-transport-mismatch");});
  for (const [label,mutate] of [
    ["listing alias",f=>f.extension.extensionId="fixture.sample"],
    ["zero identity",f=>f.extension.extensionId="00000000-0000-0000-0000-000000000000"],
    ["wrong extension",f=>f.extension.extensionName="Other"],
    ["duplicate listing",f=>f.raw.results[0].extensions.push(f.extension)],
    ["missing exact version",f=>f.release.version="1.2.4"],
    ["duplicate exact variant",f=>f.extension.versions.push({...f.release})],
    ["universal instead of requested platform",f=>delete f.release.targetPlatform],
    ["unknown platform on same version",f=>f.extension.versions.push({...f.release,targetPlatform:"unknown"})],
    ["missing package asset",f=>f.release.files=[]],
    ["malformed package declaration",f=>delete f.release.files[0].source],
    ["duplicate package asset",f=>f.release.files.push({...f.release.files[0]})],
    ["host suffix lookalike",f=>f.release.fallbackAssetUri=fallback.replace("vsassets.io","vsassets.io.evil.invalid")],
    ["URL credentials",f=>f.release.fallbackAssetUri=fallback.replace("https://","https://user@")],
    ["cross-version fallback",f=>f.release.fallbackAssetUri=fallback.replace("1.2.3","1.2.4")],
    ["redirect query",f=>f.release.fallbackAssetUri=fallback+"?redirect=true"],
    ["missing affirmative public listing flag",f=>delete f.extension.flags],
    ["nonpublic listing",f=>f.extension.flags="validated"],
    ["blocked listing",f=>f.extension.flags="public, BLOCKED"],
    ["blocked release object",f=>f.release.blocking={origin:"registry"}],
    ["impossible timestamp",f=>f.release.lastUpdated="2026-02-30T00:00:00Z"]
  ]) it("rejects listing evidence: "+label,()=>{const f=fixture();mutate(f);f.input.before=f.metadata();fail(f.input,"listing-slot-unresolved");});
  it("rejects duplicate JSON keys, including escaped keys",()=>{
    for(const addition of ['"extensionId":"evil",','"extension\\u0049d":"evil",']){
      const {input}=fixture();
      input.before.body=Buffer.from(input.before.body.toString().replace('"extensionId":',addition+'"extensionId":'));
      input.before.content_length=input.before.body.length;fail(input,"invalid-capture");
    }
  });
  it("rejects invalid UTF-8 and excessive nested metadata",()=>{
    const {input}=fixture();
    for(const body of [Buffer.from([0xff]),Buffer.from("[".repeat(66)+"0"+"]".repeat(66))]){
      input.before.body=body;input.before.content_length=body.length;fail(input,"invalid-capture");
    }
  });
  it("rejects same slot but changed listing identity, publisher identity or updated time after download",()=>{
    for(const mutation of [
      f=>f.extension.extensionId="33333333-3333-4333-8333-333333333333",
      f=>f.extension.publisher.publisherId="44444444-4444-4444-8444-444444444444",
      f=>f.release.lastUpdated="2027-01-01T12:00:00Z"
    ]){const f=fixture();mutation(f);f.input.after=f.metadata(f.raw,5);fail(f.input,"listing-slot-changed");}
  });
  it("allows unrelated metadata drift but hashes both exact observations",()=>{
    const f=fixture();f.extension.displayName="Updated title";f.input.after=f.metadata(f.raw,5);
    const r=rehearseMarketplaceCapture(f.input);
    assert.equal(r.matched,true);
    assert.notEqual(r.integrityEvidence.before_metadata_sha256,r.integrityEvidence.after_metadata_sha256);
  });
  for (const [label,mutate] of [
    ["omitted platform query",r=>{r.request_url=r.request_url.split("?")[0];r.response_url=r.request_url;}],
    ["arbitrary file source",r=>{r.request_url="https://untrusted.invalid/not-used";r.response_url=r.request_url;}],
    ["redirect",r=>r.redirects=["https://other.invalid/package"]],
    ["cross-origin response",r=>r.response_url="https://other.invalid/package"],
    ["truncated bytes",r=>r.content_length--],["wrong MIME",r=>r.content_type="text/html"],["HTTP 302",r=>r.status=302]
  ]) it("rejects package transport: "+label,()=>{const {input}=fixture();mutate(input.download);fail(input,"artifact-transport-mismatch");});
  it("rejects stale, reversed, zero-duration and future observations",()=>{
    for(const mutate of [
      r=>r.claimedAt=iso(2),r=>r.before.completed_at=iso(4),r=>r.download.started_at=iso(5),
      r=>r.after.completed_at=iso(5),r=>r.after.completed_at=iso(9),r=>r.now=iso(17),
      r=>r.after.started_at="2026-02-30T00:00:00.000Z",r=>delete r.claimedAt
    ]){const {input}=fixture();mutate(input);fail(input,"stale-or-unordered-capture");}
  });
  it("compares actual package bytes and byte count, not self-asserted digest",()=>{
    const f=fixture();f.input.download.body=Buffer.from(fixtureBytes);f.input.download.body[0]^=1;
    fail(f.input,"artifact-mismatch");
    f.input.download.body=fixtureBytes;f.input.expectedArtifact.artifact_bytes++;
    fail(f.input,"artifact-mismatch");
  });
  it("rejects incomplete, oversized or self-asserted artifact expectations",()=>{
    for(const mutate of [a=>delete a.artifact_sha256,a=>a.artifact_bytes=512*1024*1024+1,
      a=>a.original_registry_artifact=true]){
      const {input}=fixture();mutate(input.expectedArtifact);fail(input,"invalid-artifact-expectation");
    }
  });
});
