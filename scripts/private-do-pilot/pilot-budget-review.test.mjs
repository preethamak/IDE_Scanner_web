import { test } from "vitest";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { FREE_CEILINGS, reviewPilotBudget, reviewFreshWaveCapacity, runPilotBudgetCli } from "./pilot-budget-review.mjs";

import { planDistinctBackfillWave } from "./pilot-backfill-wave.mjs";
import { buildCandidateManifest, encodeCandidateManifest, manifestDigest } from "../candidate-manifest.mjs";

const meter = (doRequests, rowsRead, rowsWritten, durationMilliGbSeconds, workerRequests, storageBytes) =>
  ({ doRequests, rowsRead, rowsWritten, durationMilliGbSeconds, workerRequests, storageBytes });
const plus = (left, right) => Object.fromEntries(Object.keys(left).map(key => [key, left[key] + right[key]]));
const namespace = (doRequests, rowsRead, rowsWritten, durationMilliGbSeconds, storageBytes) =>
  ({ doRequests, rowsRead, rowsWritten, durationMilliGbSeconds, storageBytes });
const counts = (bytes = 0) => Array(16).fill(bytes);
const snap = (time, account, ns, workerRequests, shards, controlBytes) => ({
  at: `2026-12-30T${time}.000Z`, settled: true, account, namespace: ns, workerRequests, shards, controlBytes,
});
function fixture() {
  const a = snap("09:00:00", meter(100, 500, 30, 5_000, 50, 500_000),
    namespace(0, 0, 0, 0, 0), 0, counts(), 0);
  const b = snap("09:10:00", plus(a.account, meter(226, 550, 330, 40_000, 105, 2_000_000)),
    namespace(220, 500, 320, 35_000, 1_900_000), 101, counts(100_000), 100_000);
  const c = snap("09:20:00", plus(b.account, meter(20, 100, 5, 1_000, 10, 10_000)),
    { ...b.namespace }, 101, b.shards.slice(), b.controlBytes);
  const d = snap("09:40:00", plus(c.account, meter(1850, 9200, 3000, 100_000, 913, 14_500_000)),
    plus(c.namespace, namespace(1818, 9000, 2800, 95_000, 14_300_000)), 1003, counts(1_000_000), 200_000);
  const phase = (before, after, verifiedReports, samples) => ({
    before, after, verifiedReports, verifiedObjects: verifiedReports * 5,
    integrityVerified: true, failures: 0, uncertain: false,
    sealed: verifiedReports === 90,
    cpu: { unsampled: true, samples, p95Ms: 3.5, maxMs: 6.5 },
  });
  return {
    schema: "abscissa-do-pilot-budget-v1", plan: "workers_free", datasetKind: "synthetic",
    pilotSourceCommit: "a".repeat(40), manifestSha256: "b".repeat(64),
    scopeVerified: true, quotasVerified: true, allCountersIncludeFailures: true,
    quotas: { ...FREE_CEILINGS },
    remainingBaseline: Object.fromEntries(Object.keys(FREE_CEILINGS).map(key => [key, 0])),
    reserve: Object.fromEntries(Object.entries(FREE_CEILINGS).map(([key, value]) => [key, Math.ceil(value / 5)])),
    first10: phase(a, b, 10, 101), remaining90: phase(c, d, 90, 902),
  };
}
test("first ten may be reviewable, not a daily estimate or authorization", () => {
  const input = fixture();
  delete input.remaining90;
  const result = reviewPilotBudget(input);
  assert.equal(result.status, "phase-one-only");
  assert.equal(result.maxPilotShapedReportsAsOfSnapshot, 0);
  assert.equal(result.phaseTwoModelReviewable, true);
  assert.equal(result.phaseTwoModelReports, 90);
  assert.equal(result.activationAuthorized, false);
  assert.equal(result.currentHeadroomVerified, false);
});
test("both separately measured phases include other account activity and choose worst rounded cost", () => {
  const result = reviewPilotBudget(fixture());
  assert.equal(result.status, "two-phase-model");
  assert.equal(result.maxPilotShapedReportsAsOfSnapshot, 1000);
  assert.equal(result.dimensions.doRequests.unitsPerReport, 23); // ceil(226/10)
  assert.equal(result.dimensions.rowsRead.unitsPerReport, 103); // ceil(9200/90)
  assert.equal(result.dimensions.rowsWritten.unitsPerReport, 34); // ceil(3000/90)
  assert.equal(result.dimensions.workerRequests.unitsPerReport, 11);
  assert.equal(result.dimensions.durationMilliGbSeconds.unitsPerReport, 4000);
  assert.equal(result.dimensions.storageBytes.unitsPerReport, 200000);
  assert.deepEqual(result.limitingDimensions, ["initial_wave_cap"]);
  assert.equal(result.activationAuthorized, false);
  assert.equal(result.currentHeadroomVerified, false);
});
test("retrospective UTC-day measurements are explicitly not current headroom or approval", () => {
  const input = fixture();
  for (const phase of [input.first10, input.remaining90]) {
    for (const snapshot of [phase.before, phase.after]) snapshot.at = snapshot.at.replace("2026-12-30", "2025-01-02");
  }
  const result = reviewPilotBudget(input);
  assert.equal(result.status, "two-phase-model");
  assert.equal(result.utcQuotaDay, "2025-01-02");
  assert.equal(result.asOf, "2025-01-02T09:40:00.000Z");
  assert.equal(result.maxPilotShapedReportsAsOfSnapshot, 1000);
  assert.equal(result.activationAuthorized, false);
  assert.equal(result.currentHeadroomVerified, false);
  assert.equal(Object.hasOwn(result, "maxPilotShapedReportsToday"), false);
  delete input.remaining90;
  const preliminary = reviewPilotBudget(input);
  assert.equal(preliminary.phaseTwoModelReviewable, true);
  assert.equal(preliminary.currentHeadroomVerified, false);
  assert.equal(Object.hasOwn(preliminary, "phaseTwoReviewable"), false);
});
test("daily account usage, rest-of-day baseline and separate reserve bound the batch", () => {
  const input = fixture();
  input.quotas.rowsWritten = 5000;
  input.reserve.rowsWritten = 1000;
  input.remainingBaseline.rowsWritten = 200;
  const result = reviewPilotBudget(input);
  const remaining = 5000 - input.remaining90.after.account.rowsWritten - 200 - 1000;
  assert.equal(result.dimensions.rowsWritten.remaining, remaining);
  assert.equal(result.maxPilotShapedReportsAsOfSnapshot, Math.floor(remaining / 34));
  assert.deepEqual(result.limitingDimensions, ["rowsWritten"]);
});
test("shared Worker usage can force zero even with available DO quota", () => {
  const input = fixture();
  input.quotas.workerRequests = 1200;
  input.reserve.workerRequests = 240;
  input.remainingBaseline.workerRequests = 100;
  const result = reviewPilotBudget(input);
  assert.equal(result.status, "two-phase-model");
  assert.equal(result.maxPilotShapedReportsAsOfSnapshot, 0);
  assert.deepEqual(result.limitingDimensions, ["workerRequests"]);
});
test("exact physical sizes incl controller protect account and hottest object even if provider storage is lower", () => {
  const input = fixture();
  input.remaining90.after.shards = counts(100_000);
  input.remaining90.after.shards[0] = 18_000_000;
  input.remaining90.after.controlBytes = 600_000;
  input.quotas.shardBytes = 30_000_000;
  input.reserve.shardBytes = 6_000_000;
  const result = reviewPilotBudget(input);
  assert.equal(result.status, "two-phase-model");
  const physical = 18_000_000 + 15 * 100_000 + 600_000;
  const physicalDelta = physical - 1_700_000;
  const rate = Math.ceil(physicalDelta / 90);
  assert.equal(result.dimensions.storageBytes.unitsPerReport, rate);
  assert.equal(result.dimensions.storageBytes.used,
    physical + input.remaining90.after.account.storageBytes - input.remaining90.after.namespace.storageBytes);
  assert.equal(result.dimensions.shardBytes.used, 18_000_000);
  assert.equal(result.dimensions.shardBytes.unitsPerReport, rate);
  assert.equal(result.maxPilotShapedReportsAsOfSnapshot, Math.floor(6_000_000 / rate));
  assert.deepEqual(result.limitingDimensions, ["shardBytes"]);
});
test("cold/account storage consumes independent storage budget", () => {
  const input = fixture();
  for (const phase of [input.first10, input.remaining90]) {
    for (const snapshot of [phase.before, phase.after]) snapshot.account.storageBytes += 3_982_000_000;
  }
  const result = reviewPilotBudget(input);
  assert.equal(result.status, "two-phase-model");
  assert.ok(result.maxPilotShapedReportsAsOfSnapshot < 10);
  assert.deepEqual(result.limitingDimensions, ["storageBytes"]);
});
const invalidCases = [
  ["unverified free plan", input => { input.quotasVerified = false; }],
  ["wrong dataset", input => { input.datasetKind = "real"; }],
  ["missing pilot source", input => { delete input.pilotSourceCommit; }],
  ["scope not verified", input => { input.scopeVerified = false; }],
  ["quota above free", input => { input.quotas.rowsWritten = 100_001; }],
  ["missing baseline", input => { delete input.remainingBaseline.workerRequests; }],
  ["reserve below 20 percent", input => { input.reserve.doRequests = 19_999; }],
  ["measurement not settled", input => { input.remaining90.after.settled = false; }],
  ["noncanonical time", input => { input.first10.before.at = "2026-12-30T09:00:00Z"; }],
  ["cross UTC", input => { input.remaining90.after.at = "2026-12-31T09:40:00.000Z"; }],
  ["counter regression", input => { input.remaining90.after.account.rowsWritten = 10; }],
  ["namespace delta greater than account", input => { input.remaining90.after.namespace.rowsRead += 5000; }],
  ["unknown duration", input => { delete input.first10.after.account.durationMilliGbSeconds; }],
  ["zero measured duration", input => { input.first10.after.account.durationMilliGbSeconds = 5000; input.first10.after.namespace.durationMilliGbSeconds = 0; }],
  ["wrong numeric type", input => { input.first10.after.account.rowsRead = "1050"; }],
  ["unsafe number", input => { input.first10.after.account.rowsRead = Number.MAX_SAFE_INTEGER + 1; }],
  ["missing physical control", input => { delete input.remaining90.after.controlBytes; }],
  ["incomplete shard set", input => { input.remaining90.after.shards.pop(); }],
  ["physical regressions", input => { input.remaining90.after.shards[5] = 0; }],
  ["physical cap", input => { input.remaining90.after.shards[5] = 26_000_000; }],
  ["nonempty pilot before", input => { input.first10.before.namespace.doRequests = 1; }],
  ["pilot request cap", input => { input.remaining90.after.namespace.doRequests += 1500; input.remaining90.after.account.doRequests += 1500; }],
  ["interphase pilot activity", input => { input.remaining90.before.namespace.rowsRead++; }],
  ["overlap phase", input => { input.remaining90.before.at = input.first10.after.at; }],
  ["CPU p95 boundary", input => { input.first10.cpu.p95Ms = 8; input.first10.cpu.maxMs = 9; }],
  ["CPU max boundary", input => { input.first10.cpu.maxMs = 10; }],
  ["incomplete invocation metrics", input => { input.first10.cpu.samples--; }],
  ["sampled invocation metrics", input => { input.remaining90.cpu.unsampled = false; }],
  ["extra Worker request", input => { input.remaining90.after.workerRequests++; }],
  ["failed operation", input => { input.first10.failures = 1; }],
  ["uncertain operation", input => { input.remaining90.uncertain = true; }],
  ["wrong evidence count", input => { input.remaining90.verifiedObjects = 449; }],
  ["final not sealed", input => { input.remaining90.sealed = false; }],
  ["failure counters not included", input => { input.allCountersIncludeFailures = false; }],
];
for (const [name, corrupt] of invalidCases) {
  test(`blocks ${name}`, () => {
    const input = fixture();
    corrupt(input);
    const result = reviewPilotBudget(input);
    assert.equal(result.status, "blocked");
    assert.equal(result.maxPilotShapedReportsAsOfSnapshot, 0);
    assert.equal(result.phaseTwoModelReviewable, false);
    assert.equal(result.activationAuthorized, false);
    assert.equal(result.currentHeadroomVerified, false);
  });
}

test("invalid JSON and oversize input emit only a fixed reason and zero", () => {
  assert.equal(runPilotBudgetCli("{secret-like").reason, "invalid-json");
  assert.equal(runPilotBudgetCli("x".repeat(128 * 1024 + 1)).reason, "oversize-evidence");
});
test("offline CLI consumes JSON from stdin and exits nonzero on unknown evidence", () => {
  const cli = fileURLToPath(new URL("./pilot-budget-review.mjs", import.meta.url));
  const run = input => spawnSync(process.execPath, [cli], { input, encoding: "utf8" });
  const okay = run(JSON.stringify(fixture()));
  assert.equal(okay.status, 0, okay.stderr);
  assert.equal(JSON.parse(okay.stdout).maxPilotShapedReportsAsOfSnapshot, 1000);
  const missing = run("{}");
  assert.equal(missing.status, 1, missing.stderr);
  assert.equal(JSON.parse(missing.stdout).maxPilotShapedReportsAsOfSnapshot, 0);
  const large = run("x".repeat(128 * 1024 + 1));
  assert.equal(large.status, 1, large.stderr);
  assert.equal(JSON.parse(large.stdout).reason, "oversize-evidence");
});

function waveFixture() {
  const pilotEvidence=fixture(), snapshot=structuredClone(pilotEvidence.remaining90.after);
  snapshot.at="2026-12-30T09:45:00.000Z";
  const observation={snapshot,scopeVerified:true,quotasVerified:true,allCountersIncludeFailures:true,
    pilotSourceCommit:pilotEvidence.pilotSourceCommit,manifestSha256:pilotEvidence.manifestSha256,
    quotas:{...pilotEvidence.quotas},remainingBaseline:{...pilotEvidence.remainingBaseline},reserve:{...pilotEvidence.reserve},
    pilotScopeSha256:"e".repeat(64),archiveScopeVerified:true,archiveAsOf:snapshot.at,archiveScopeSha256:"d".repeat(64),archiveStorageMeterBytes:0,archiveCpu:{asOf:snapshot.at,from:"2026-12-30T09:40:00.000Z",archiveScopeSha256:"d".repeat(64),unsampled:true,allCountersIncludeFailures:true,samples:100,failures:0,p95Ms:3,maxMs:5},
    archiveShards:Array.from({length:16},(_,i)=>({name:"report-archive-v1-"+i.toString(16),payloadBytes:900000,physicalBytes:1000000,objectCount:31}))};
  const users=["previous","new","covered","cached","another"].map((id,rank)=>({extensionId:"fixture."+id,version:"1.1.0",rank,source:rank===3?"d1-catalog":"marketplace",registry:"vs-marketplace"}));
  const scannerBuild="c".repeat(40), manifestContent=encodeCandidateManifest(buildCandidateManifest({scannerBuild,candidates:users,observedAt:snapshot.at}));
  const manifestSha256=manifestDigest(manifestContent);
  const inventory={scopeVerified:true,asOf:snapshot.at,archiveScopeSha256:observation.archiveScopeSha256,manifestSha256,releases:[
    {extensionId:"fixture.previous",registry:"vs-marketplace",version:"1.0.0",scannerBuild},
    {extensionId:"fixture.covered",registry:"vs-marketplace",version:"1.1.0",scannerBuild}]};
  return {pilotEvidence,observation,now:"2026-12-30T09:46:00.000Z",manifestContent,manifestSha256,scannerBuild,inventory};
}
test("fresh review reuses sealed pilot slope, includes conservative archive caps and chooses distinct uncovered IDs first",()=>{
  const q=waveFixture(), capacity=reviewFreshWaveCapacity(q.pilotEvidence,q.observation,q.now);
  assert.equal(capacity.status,"review-only");
  assert.equal(capacity.maximum,Math.floor((160000000-900000)/240000));
  assert.equal(capacity.dimensions.doRequests.unitsPerReport,28);
  assert.equal(capacity.dimensions.rowsWritten.unitsPerReport,41);
  const wave=planDistinctBackfillWave(q);
  assert.equal(wave.status,"review-only");
  assert.deepEqual(wave.selected.map(x=>[x.extensionId,x.reason]),[["fixture.new","distinct-id"],["fixture.another","distinct-id"],["fixture.previous","release-refresh"]]);
  assert.equal(wave.alreadyCovered,1);assert.equal(wave.withheld,1);
  assert.equal(wave.activationAuthorized,false);assert.equal(wave.currentHeadroomVerified,false);
  assert.equal(wave.exactArtifactAdmissionRequired,true);
});
test("no positive wave without separately completed 10+90 and fresh scoped evidence",()=>{
  for(const mutate of [q=>delete q.pilotEvidence.remaining90,q=>q.observation.snapshot.settled=false,q=>q.observation.scopeVerified=false,
    q=>q.observation.snapshot.at="2026-12-30T09:39:00.000Z",q=>q.now="2026-12-30T10:01:00.000Z",
    q=>q.observation.archiveScopeVerified=false,q=>q.observation.archiveAsOf="2026-12-30T09:44:00.000Z",q=>q.observation.archiveShards.pop(),q=>q.observation.archiveShards[0].name="wrong",
    q=>q.observation.archiveShards[0].payloadBytes=1000001,q=>delete q.observation.remainingBaseline.rowsRead,
    q=>q.pilotEvidence.remaining90.cpu.p95Ms=9,q=>delete q.observation.archiveCpu,q=>q.observation.archiveCpu.p95Ms=8,q=>q.observation.archiveCpu.samples=0,q=>q.observation.snapshot.namespace.rowsRead++]) {
    const q=waveFixture();mutate(q);const r=planDistinctBackfillWave(q);
    assert.equal(r.status,"blocked");assert.deepEqual(r.selected,[]);assert.equal(r.activationAuthorized,false);
  }
});
test("fresh UTC reset allows review only with idle sealed pilot, not stale daily meters",()=>{
  const q=waveFixture(),s=q.observation.snapshot;
  s.at="2026-12-31T00:05:00.000Z";q.now="2026-12-31T00:06:00.000Z";q.inventory.asOf=s.at;q.observation.archiveAsOf=s.at;q.observation.archiveCpu.asOf=s.at;q.observation.archiveCpu.from="2026-12-31T00:01:00.000Z";
  for(const key of Object.keys(s.namespace))if(key!=="storageBytes")s.namespace[key]=0;
  for(const key of Object.keys(s.account))if(key!=="storageBytes")s.account[key]=0;
  s.workerRequests=0;
  assert.equal(planDistinctBackfillWave(q).status,"blocked"); // previous-day pinned metadata
  const refreshed=JSON.parse(q.manifestContent);refreshed.generated_at=s.at;
  q.manifestContent=encodeCandidateManifest(refreshed);q.manifestSha256=manifestDigest(q.manifestContent);q.inventory.manifestSha256=q.manifestSha256;
  assert.equal(planDistinctBackfillWave(q).status,"review-only");
  s.namespace.rowsRead=1;s.account.rowsRead=1;
  assert.equal(planDistinctBackfillWave(q).status,"blocked");
});
test("every budget dimension can independently stop and exact release inventory remains pinned",()=>{
  for(const key of ["doRequests","rowsRead","rowsWritten","durationMilliGbSeconds","workerRequests","storageBytes"]){
    const q=waveFixture();q.observation.remainingBaseline[key]=q.observation.quotas[key]-q.observation.reserve[key];
    assert.equal(planDistinctBackfillWave(q).status,"blocked");
  }
  for(const mutate of [q=>q.manifestSha256="0".repeat(64),q=>q.inventory.scopeVerified=false,q=>q.inventory.releases.push(q.inventory.releases[0]),q=>q.inventory.asOf="2026-12-30T09:44:00.000Z"]){
    const q=waveFixture();mutate(q);assert.equal(planDistinctBackfillWave(q).status,"blocked");
  }
});
test("strict wave ceiling cannot be bypassed with more eligible identities",()=>{
  const q=waveFixture(), candidates=Array.from({length:10000},(_,rank)=>({extensionId:"fixture.scale-"+rank,version:"1.0.0",source:"marketplace",rank}));
  q.manifestContent=encodeCandidateManifest(buildCandidateManifest({scannerBuild:q.scannerBuild,candidates,observedAt:q.observation.snapshot.at}));
  q.manifestSha256=manifestDigest(q.manifestContent);q.inventory.manifestSha256=q.manifestSha256;q.inventory.releases=[];
  const result=planDistinctBackfillWave(q);
  assert.equal(result.selected.length,result.maximum);
  assert.equal(result.eligibleRemaining,10000-result.maximum);
  assert.equal(new Set(result.selected.map(x=>x.extensionId)).size,result.maximum);
});

test("separate target meter cannot consume pilot scope or hide physical storage",()=>{
  const q=waveFixture(), o=q.observation;
  const r=reviewFreshWaveCapacity(q.pilotEvidence,o,q.now);
  const original=reviewPilotBudget(q.pilotEvidence).dimensions.storageBytes.used;
  assert.equal(r.dimensions.storageBytes.used,original+16000000);
  o.archiveScopeSha256=o.pilotScopeSha256;
  assert.equal(planDistinctBackfillWave(q).status,"blocked");
  o.archiveScopeSha256="d".repeat(64);q.inventory.archiveScopeSha256="f".repeat(64);
  assert.equal(planDistinctBackfillWave(q).status,"blocked");
});
test("target shard logical object and physical reserve can block all new waves",()=>{
  for(const mutate of [s=>s.objectCount=8000,s=>{s.payloadBytes=160000000;s.physicalBytes=160000000;},s=>s.physicalBytes=200000000]){
    const q=waveFixture();mutate(q.observation.archiveShards[0]);
    const capacity=reviewFreshWaveCapacity(q.pilotEvidence,q.observation,q.now);
    assert.equal(capacity.status,"review-only");assert.equal(capacity.maximum,0);
    assert.equal(planDistinctBackfillWave(q).status,"blocked");
  }
});

test("logical ID already represented by another registry is provider refresh, never a new distinct extension",()=>{
  const q=waveFixture();q.inventory.releases.push({extensionId:"Fixture.New",registry:"openvsx",version:"1.1.0",scannerBuild:q.scannerBuild});
  const result=planDistinctBackfillWave(q);
  assert.deepEqual(result.selected.map(x=>[x.extensionId,x.reason]),[["fixture.another","distinct-id"],["fixture.previous","release-refresh"],["fixture.new","provider-refresh"]]);
});
test("pinned candidate metadata must be valid, not future and on the fresh UTC day",()=>{
  for(const generated_at of ["bad","2026-12-29T23:59:59.000Z","2026-12-30T09:45:01.000Z","2026-12-30T09:44:00Z"]) {
    const q=waveFixture(), manifest=JSON.parse(q.manifestContent);manifest.generated_at=generated_at;
    q.manifestContent=encodeCandidateManifest(manifest);q.manifestSha256=manifestDigest(q.manifestContent);q.inventory.manifestSha256=q.manifestSha256;
    const result=planDistinctBackfillWave(q);assert.equal(result.reason,"stale-or-invalid-candidate-manifest");
  }
});

test("10k distinct target can resume with over 10k historical release identities",()=>{
  const q=waveFixture(), candidates=Array.from({length:10000},(_,rank)=>({extensionId:"fixture.scale-"+rank,version:"2.0.0",source:"marketplace",rank}));
  q.manifestContent=encodeCandidateManifest(buildCandidateManifest({scannerBuild:q.scannerBuild,candidates,observedAt:q.observation.snapshot.at}));
  q.manifestSha256=manifestDigest(q.manifestContent);q.inventory.manifestSha256=q.manifestSha256;
  // 9,999 existing IDs, including 1,001 historical revisions. The last
  // distinct ID must outrank every previously covered release refresh.
  q.inventory.releases=candidates.slice(0,9999).map(x=>({extensionId:x.extensionId,registry:"vs-marketplace",version:"1.0.0",scannerBuild:q.scannerBuild}));
  q.inventory.releases.push(...candidates.slice(0,1001).map(x=>({extensionId:x.extensionId,registry:"vs-marketplace",version:"2.0.0",scannerBuild:q.scannerBuild})));
  q.observation.archiveShards.forEach(s=>{s.payloadBytes=14000000;s.physicalBytes=18000000;s.objectCount=3438;});
  const result=planDistinctBackfillWave(q);
  assert.equal(q.inventory.releases.length,11000);
  assert.equal(result.status,"review-only");
  assert.equal(result.alreadyCovered,1001);
  assert.deepEqual([result.selected[0].extensionId,result.selected[0].reason],["fixture.scale-9999","distinct-id"]);
  assert.equal(result.selected.length,result.maximum);
  assert.equal(result.eligibleRemaining,8999-result.maximum);
  assert.equal(result.activationAuthorized,false);
  q.inventory.releases.push(q.inventory.releases.at(-1));
  assert.equal(planDistinctBackfillWave(q).reason,"duplicate-completion-inventory");
});
test("oversized offline historical inventory is rejected, never truncated",()=>{
  const q=waveFixture();
  q.inventory.releases=Array(50001).fill(q.inventory.releases[0]);
  const result=planDistinctBackfillWave(q);
  assert.equal(result.reason,"completion-inventory-review-limit");
  assert.deepEqual(result.selected,[]);
});
