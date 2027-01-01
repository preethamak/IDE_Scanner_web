import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ACQUISITION_DOMAIN, rehearseIndependentAcquisition } from "./independent-acquisition-rehearsal.mjs";

const iso = minute => new Date(Date.UTC(2027,0,1,12,minute)).toISOString();
const hash = ch => ch.repeat(64);
function fixture(registry = "vs-marketplace", target_platform = "linux-x64") {
  const keys = generateKeyPairSync("ed25519");
  const key_sha256 = createHash("sha256").update(keys.publicKey.export({type:"spki",format:"der"})).digest("hex");
  const binding = { scan_generation:"00000000-0000-4000-8000-000000000001",job_id:"00000000-0000-4000-8000-000000000002",
    provider_request:{extension_id:"fixture.publisher",version:"1.0.0",registry,target_platform},
    listing_id:"fixture-listing",attempt:{attempt_count:2,runner_id:"runner-a",github_run_id:3,scanner_build:"a".repeat(40)},
    callback_sha256:hash("b"),artifact_sha256:hash("c"),artifact_bytes:123 };
  const authority = { authority_id:"independent-verifier",scanner_principal:"scanner-service",registry,
    public_key_pem:keys.publicKey.export({type:"spki",format:"pem"}),key_sha256,not_before:iso(0),not_after:iso(30),revoked:false };
  const receipt = { schema_version:1,method:"independent-exact-registry-download-sha256",evidence_id:"fixture-receipt",
    authority_id:authority.authority_id,key_sha256,binding:structuredClone(binding),registry_integrity_sha256:hash("d"),
    observed_at:iso(2),issued_at:iso(3),expires_at:iso(10) };
  const envelope = (payload = JSON.stringify(receipt), signingKey = keys.privateKey, domain = ACQUISITION_DOMAIN) =>
    ({payload,signature:sign(null,Buffer.from(domain+payload),signingKey).toString("hex")});
  const input = {binding,claimedAt:iso(1),authority,envelope:envelope(),now:iso(4)};
  return {input,receipt,envelope,keys};
}
const fail = (input, reason) => expect(rehearseIndependentAcquisition(input)).toMatchObject({
  matched:false,signatureVerified:false,provenanceVerified:false,activationAuthorized:false,...(reason?{reason}:{})
});
describe("inactive independently signed acquisition receipt", () => {
  it.each([["vs-marketplace","linux-x64"],["openvsx","universal"]])("checks exact signed evidence, not publication (%s)",(registry,platform)=>{
    const {input}=fixture(registry,platform);
    expect(rehearseIndependentAcquisition(input)).toEqual({matched:true,reason:"matched",signatureVerified:true,
      evidenceId:"fixture-receipt",provenanceVerified:false,activationAuthorized:false});
  });
  it.each([
    ["registry","openvsx"],["extension_id","fixture.other"],["version","2.0.0"],["target_platform","win32-x64"]
  ])("rejects mismatched requested %s even if independently signed",(field,value)=>{
    const {input,receipt,envelope}=fixture();
    receipt.binding.provider_request[field]=value;
    if (field==="registry") receipt.binding.provider_request.target_platform="universal";
    input.envelope=envelope();fail(input,"binding-mismatch");
  });
  it.each([["listing_id","other-listing"],["scan_generation","00000000-0000-4000-8000-000000000003"],
    ["job_id","00000000-0000-4000-8000-000000000004"],["callback_sha256",hash("e")],["artifact_sha256",hash("f")],["artifact_bytes",124]])(
    "rejects mismatched %s despite signature",(field,value)=>{
      const {input,receipt,envelope}=fixture();receipt.binding[field]=value;input.envelope=envelope();fail(input,"binding-mismatch");
    });
  it.each([["attempt_count",3],["runner_id","runner-b"],["github_run_id",4],["scanner_build","b".repeat(40)]])(
    "rejects stale attempt field %s",(field,value)=>{
      const {input,receipt,envelope}=fixture();receipt.binding.attempt[field]=value;input.envelope=envelope();fail(input,"binding-mismatch");
    });
  it.each([["observed_at",iso(0)],["issued_at",iso(5)],["expires_at",iso(4)],["expires_at",iso(18)],["issued_at",iso(1)]])(
    "rejects noncurrent temporal evidence %s",(field,value)=>{
      const {input,receipt,envelope}=fixture();receipt[field]=value;input.envelope=envelope();fail(input,"stale-evidence");
    });
  it("rejects self authority, revoked or expired key, scope mismatch and substituted key",()=>{
    for (const mut of [
      a=>a.authority_id=a.scanner_principal, a=>a.authority_id="runner-a",a=>a.revoked=true,
      a=>a.not_after=iso(4),a=>a.registry="openvsx",a=>a.key_sha256=hash("e"),
      a=>a.public_key_pem=generateKeyPairSync("ed25519").publicKey.export({type:"spki",format:"pem"})
    ]) {const {input}=fixture();mut(input.authority);fail(input,"untrusted-authority");}
  });
  it("rejects private, decorated and noncanonical public PEM",()=>{
    const {input,keys}=fixture();
    const publicPem=input.authority.public_key_pem;
    for(const pem of [keys.privateKey.export({type:"pkcs8",format:"pem"}),publicPem+"\n", publicPem+publicPem]) {
      input.authority.public_key_pem=pem;fail(input,"untrusted-authority");
    }
  });
  it("rejects alias version rather than claiming immutable identity",()=>{
    const {input}=fixture();input.binding.provider_request.version="latest";fail(input,"invalid-expectation");
  });
  it("rejects caller key/unsigned/tampered/domain-confused receipt",()=>{
    const {input,receipt,envelope}=fixture();
    fail({...input,envelope:{...input.envelope,public_key_pem:input.authority.public_key_pem}},"invalid-envelope");
    fail({...input,envelope:{payload:input.envelope.payload,signature:"0".repeat(128)}},"invalid-signature");
    fail({...input,envelope:envelope(undefined,generateKeyPairSync("ed25519").privateKey)},"invalid-signature");
    fail({...input,envelope:envelope(undefined,undefined,"wrong-domain")},"invalid-signature");
    receipt.registry_integrity_sha256=hash("f");
    fail({...input,envelope:{...input.envelope,payload:JSON.stringify(receipt)}},"invalid-signature");
    fail({...input,authority:null},"untrusted-authority");
  });
  it("rejects signed malformed or noncanonical wire forms",()=>{
    const {input,receipt,envelope}=fixture();
    for (const payload of [" "+JSON.stringify(receipt), JSON.stringify(receipt).replace('{"schema_version":1','{"schema_version":1,"schema_version":1'),
      JSON.stringify({...receipt,original_registry_artifact:true}),JSON.stringify({...receipt,observed_at:"2027-02-30T12:02:00.000Z"})])
      fail({...input,envelope:envelope(payload)},"invalid-envelope");
    fail({...input,binding:{...input.binding,listing_id:undefined}},"invalid-expectation");
    fail({...input,binding:{...input.binding,provider_request:{...input.binding.provider_request,version:"1.0.0\n"}}},"invalid-expectation");
  });
});
