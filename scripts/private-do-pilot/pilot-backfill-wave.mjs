import { readCandidateManifest, candidateManifestIsFresh } from "../candidate-manifest.mjs";
import { reviewFreshWaveCapacity } from "./pilot-budget-review.mjs";

// The candidate cap is a distinct-ID cap, not a historical release cap.
// Bound the offline review input independently: 50k exact rows allow a
// 10k-ID inventory and four further complete release/build generations.
// This is a review resource limit, not provider capacity or retention policy.
const MAX_COMPLETION_RELEASES = 50_000;

// Offline, planning only. This never queues jobs or certifies publications.
export function planDistinctBackfillWave({ pilotEvidence, observation, now, manifestContent, manifestSha256, scannerBuild, inventory }={}) {
  const blocked = reason => ({status:"blocked",reason,selected:[],activationAuthorized:false,currentHeadroomVerified:false});
  try {
    const capacity=reviewFreshWaveCapacity(pilotEvidence,observation,now);
    if(capacity.status!=="review-only"||capacity.maximum===0)return blocked(capacity.reason||"no-modeled-headroom");
    const manifest=readCandidateManifest(manifestContent,manifestSha256,scannerBuild);
    if(!candidateManifestIsFresh(manifest,capacity.asOf))
      return blocked("stale-or-invalid-candidate-manifest");
    if(!inventory||inventory.scopeVerified!==true||inventory.asOf!==observation.snapshot.at||
        inventory.archiveScopeSha256!==capacity.archiveScopeSha256||inventory.manifestSha256!==manifestSha256||!Array.isArray(inventory.releases))
      return blocked("unverified-completion-inventory");
    if(inventory.releases.length>MAX_COMPLETION_RELEASES)
      return blocked("completion-inventory-review-limit");
    // The supplied inventory is an operator attestation about previously
    // covered releases, not a provenance proof. Only an exact current
    // registry/ID/version/build match suppresses a candidate.
    const coveredIds=new Set(), covered=new Set(), exact=new Set(), identity=(registry,id)=>JSON.stringify([registry,id.toLowerCase()]);
    const key=(item,build)=>JSON.stringify([item.registry,item.extensionId.toLowerCase(),item.version,build]);
    for(const item of inventory.releases){
      if(!item||!["vs-marketplace","openvsx"].includes(item.registry)||typeof item.extensionId!=="string"||
          !/^[A-Za-z0-9][A-Za-z0-9_-]*\.[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(item.extensionId)||item.extensionId.length>255||
          typeof item.version!=="string"||!(/^[0-9][0-9A-Za-z.+-]{0,127}$/).test(item.version)||
          typeof item.scannerBuild!=="string"||!(/^[a-f0-9]{40}$/).test(item.scannerBuild))
        return blocked("invalid-completion-inventory");
      const exactKey=key(item,item.scannerBuild);
      if(exact.has(exactKey))return blocked("duplicate-completion-inventory");
      coveredIds.add(item.extensionId.toLowerCase());covered.add(identity(item.registry,item.extensionId));exact.add(exactKey);
    }
    const candidates=[],withheld=[];
    let alreadyCovered=0;
    for(const candidate of manifest.candidates){
      if(candidate.registry==="unknown"||candidate.observation!=="upstream"){withheld.push(candidate);continue;}
      if(exact.has(key(candidate,scannerBuild))){alreadyCovered++;continue;}
      const reason=!coveredIds.has(candidate.extensionId.toLowerCase())?"distinct-id":covered.has(identity(candidate.registry,candidate.extensionId))?"release-refresh":"provider-refresh";
      candidates.push({...candidate,priority:reason==="distinct-id"?0:1,reason});
    }
    // Distinct previously uncovered IDs first; then known changed releases,
    // canonical rank and manifest index as stable tie-breaker.
    const changed=item=>["new","version-changed","build-changed"].includes(item.change)?0:1;
    candidates.sort((a,b)=>a.priority-b.priority||changed(a)-changed(b)||a.rank-b.rank);
    const selected=candidates.slice(0,capacity.maximum).map(({priority,...item})=>item);
    return {status:"review-only",asOf:capacity.asOf,manifestSha256,scannerBuild,selected,
      alreadyCovered,withheld:withheld.length,eligibleRemaining:candidates.length-selected.length,
      archiveScopeSha256:capacity.archiveScopeSha256,maximum:capacity.maximum,dimensions:capacity.dimensions,limitingDimensions:capacity.limitingDimensions,activationAuthorized:false,currentHeadroomVerified:false,
      hostedSingleRpcSavingsAssumed:false,exactArtifactAdmissionRequired:true};
  }catch{return blocked("invalid-planning-input");}
}
