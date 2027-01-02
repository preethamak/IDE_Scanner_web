import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import { reportStorageFixture } from "../benchmark-report-object-storage.mjs";
import { compactCloudflareBundle } from "../report-compaction-v1.mjs";
import { stageReportObject, readReportObject } from "../cloudflare-report-object-storage.mjs";
import { createSqliteDurableArchiveFixture } from "../durable-report-object-storage.fixture.mjs";
import { stageVerifiedDurableReportObject, DURABLE_REPORT_SHARD_OBJECT_CAP, DURABLE_REPORT_SHARD_PAYLOAD_CAP, DURABLE_REPORT_SHARD_PHYSICAL_CAP } from "../durable-report-object-storage.mjs";

const hash = s => createHash("sha256").update(s).digest("hex");
const sum = values => values.reduce((a,b)=>a+b,0);
const counts = metrics => ({...metrics});
const delta = (a,b) => Object.fromEntries(Object.keys(a).map(k=>[k,b[k]-a[k]]));
const latency = values => {
  const ordered=[...values].sort((a,b)=>a-b);
  return {samples:ordered.length,p50Ms:+ordered[Math.ceil(ordered.length*.5)-1]?.toFixed(2),p95Ms:+ordered[Math.ceil(ordered.length*.95)-1]?.toFixed(2)};
};

// Mixed deterministic workload, NOT a measured production size distribution.
// Larger entries exercise the same 2,000-file, 150-finding, 300-dependency
// ceiling as the original 100-report private pilot.
export function scaleReportFixture(i, version="1.0.0", profile="mixed") {
  if(profile==="ceiling") {
    const fixture=reportStorageFixture(i), bundle=JSON.parse(fixture.report), detail=bundle.extensions[0];
    detail.version=version; detail.artifact_identity.version=version;
    if(version!=="1.0.0") detail.artifact_identity.sha256=hash(i+":"+version);
    return {id:detail.extension_id,version,tier:"large",report:JSON.stringify(bundle),previews:fixture.previews.map(p=>JSON.stringify(p))};
  }
  const tier=i%20===0?"large":i%5===0?"medium":"small";
  const [files, findings, deps, previewChars] = {small:[20,3,8,1024],medium:[200,30,50,4096],large:[2000,150,300,8192]}[tier];
  const id="fixture.scale-"+i, h=(category,n)=>hash(i+":"+category+":"+n);
  const inventory=Array.from({length:files},(_,n)=>({path:"src/module-"+n+".js",sha256:h("file",n),size_bytes:128+n*173,kind:"javascript"}));
  const previews=Array.from({length:4},(_,p)=>({path:"src/module-"+p+".js",content:Array.from({length:Math.ceil(previewChars/64)},(_,n)=>h("preview-"+p,n)).join("").slice(0,previewChars)}));
  const bundle={metadata:{profile:"deep",scanner_build:hash("fixture-build").slice(0,40),scanner_version:"fixture"},extensions:[{
    extension_id:id,version,analysis_status:"complete",decision:"review",
    artifact_identity:{extension_id:id,version,registry:"vs-marketplace",target_platform:"universal",sha256:h("artifact-"+version,0)},
    artifact_inventory:{files:inventory,source_previews:previews},findings:Array.from({length:findings},(_,n)=>({finding_id:h("finding",n),rule_id:"RULE-"+n%50,severity:"LOW",evidence_summary:h("evidence",n),file_refs:[{path:inventory[n%files].path,sha256:inventory[n%files].sha256}]})),
    dependency_inventory:Array.from({length:deps},(_,n)=>({name:"dependency-"+n,version:"1.0.0",integrity:h("dep",n)}))
  }]};
  const compact=compactCloudflareBundle(bundle,"public_intelligence");
  return {id,version,tier,report:JSON.stringify(compact.bundle),previews:compact.previews.map(p=>JSON.stringify(p.content))};
}

export async function rehearseScale(n=1000, profile="mixed", mode="baseline") {
  if(!["baseline","single-rpc"].includes(mode)) throw Error("invalid staging mode");
  if(!["mixed","ceiling"].includes(profile)||(profile==="ceiling"&&n>1000)) throw Error("profile must be mixed or ceiling (max 1000)");
  if(!Number.isSafeInteger(n)||n<1||n>10000) throw Error("count must be 1-10000");
  const f=createSqliteDurableArchiveFixture(), releases=[], tiers={small:0,medium:0,large:0};
  const writes=[],readTimes=[],retryTimes=[],revisionTimes=[], phases={};
  let rawBytes=0,pointerBytes=0,peakRss=process.memoryUsage().rss;
  const sampleMemory=()=>{peakRss=Math.max(peakRss, process.memoryUsage().rss)};
  const start=performance.now(), before=counts(f.metrics);
  const getCap=()=>[...f.shards.entries()].map(([name,s])=>({name,...s.archive.capacity()})).sort((a,b)=>a.name.localeCompare(b.name));
  const physical=()=>sum(getCap().map(x=>x.physicalBytes));
  const payload=()=>sum(getCap().map(x=>x.payloadBytes));
  const stageObject = mode==="single-rpc" ? async text=>(await stageVerifiedDurableReportObject(f.namespace,text)).marker : text=>stageReportObject(f.bucket,text);
  async function stage(fixture) {
    const texts=[fixture.report,...fixture.previews], markers=[];
    for(const text of texts) markers.push(await stageObject(text));
    rawBytes+=sum(markers.map(m=>m.bytes));
    pointerBytes+=sum(markers.map(m=>Buffer.byteLength(JSON.stringify(m))));
    return markers;
  }
  async function verify(markers,fixture) {
    const t=performance.now(), texts=[fixture.report,...fixture.previews];
    for(const [i,marker] of markers.entries()) assert.equal(await readReportObject(f.bucket,marker),texts[i]);
    readTimes.push(performance.now()-t);
  }
  try {
    for(let i=0;i<n;i++) {
      const fixture=scaleReportFixture(i,"1.0.0",profile), t=performance.now();
      tiers[fixture.tier]++;
      const markers=await stage(fixture); writes.push(performance.now()-t);
      releases.push(markers);
      if(i%50===0)sampleMemory();
    }
    const initial=counts(f.metrics), initialPhysical=physical(), initialPayload=payload();
    // Full direct read of all historical release pointers, not merely a
    // metadata count. The application ACL layer is outside this archive seam.
    for(let i=0;i<n;i++) await verify(releases[i],scaleReportFixture(i,"1.0.0",profile));
    phases.initial={...delta(before,initial),physicalBytes:initialPhysical,payloadBytes:initialPayload};
    phases.readback=delta(initial,counts(f.metrics));
    const prior=counts(f.metrics), priorCapacity=getCap();
    // Exact repeated callbacks (1%) must not append or grow the archive.
    let retries=0;
    for(let i=0;i<n;i+=100) {
      const fixture=scaleReportFixture(i,"1.0.0",profile), t=performance.now();
      const texts=[fixture.report,...fixture.previews];
      const markers=[];
      for(const data of texts)markers.push(await stageObject(data));
      assert.deepEqual(markers,releases[i]);retryTimes.push(performance.now()-t);retries++;
    }
    assert.deepEqual(getCap(),priorCapacity);
    phases.retry={retries,...delta(prior,counts(f.metrics))};
    const revisionStart=counts(f.metrics);let versions=0;
    for(let i=0;i<n;i+=10) {
      const next=scaleReportFixture(i,"1.1.0",profile),t=performance.now();
      const markers=await stage(next); revisionTimes.push(performance.now()-t);
      assert.notEqual(markers[0].key,releases[i][0].key);
      assert.deepEqual(markers.slice(1),releases[i].slice(1));
      await verify(markers,next);
      await verify(releases[i],scaleReportFixture(i,"1.0.0",profile));
      versions++;
    }
    phases.revision={versions,...delta(revisionStart,counts(f.metrics))};
    const shards=getCap(), objects=sum(shards.map(x=>x.objectCount));
    assert.equal(objects,n*5+versions);
    assert.equal(sum(shards.map(x=>x.payloadBytes)),payload());
    for(const shard of shards) {
      assert(shard.objectCount<=DURABLE_REPORT_SHARD_OBJECT_CAP);
      assert(shard.payloadBytes<=DURABLE_REPORT_SHARD_PAYLOAD_CAP);
      assert(shard.physicalBytes<=DURABLE_REPORT_SHARD_PHYSICAL_CAP);
    }
    sampleMemory();
    const total=counts(f.metrics), max=Math.max(...shards.map(s=>s.physicalBytes)), min=Math.min(...shards.map(s=>s.physicalBytes));
    return {dataset:"deterministic synthetic mix; no provider/publication/ACL activation",profile,mode,node:process.version,distinctExtensions:n,retainedReleases:n+versions,tiers,objects,rawBytes,pointerBytes,payloadBytes:payload(),physicalBytes:physical(),maxShardPhysicalBytes:max,minPopulatedShardPhysicalBytes:min,shardMaxToMean:+(max/(physical()/16)).toFixed(3),shards,phases,totals:total,latency:{stage:latency(writes),exactRead:latency(readTimes),exactRetry:latency(retryTimes),newVersionStage:latency(revisionTimes)},elapsedMs:Math.round(performance.now()-start),peakRssSampledBytes:peakRss,activationAuthorized:false};
  } finally {f.close()}
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) console.log(JSON.stringify(await rehearseScale(Number(process.argv[2]||1000),process.argv[3]||"mixed",process.argv[4]||"baseline"),null,2));
