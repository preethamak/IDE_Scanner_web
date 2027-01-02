import { readSync } from "node:fs";
import { pathToFileURL } from "node:url";

// Offline review aid only. Never import into a Worker, queue or release gate.
export const FREE_CEILINGS = Object.freeze({
  doRequests: 100_000,
  rowsRead: 5_000_000,
  rowsWritten: 100_000,
  durationMilliGbSeconds: 13_000_000,
  workerRequests: 100_000,
  storageBytes: 5_000_000_000,
  shardBytes: 1_000_000_000,
});
const METER_KEYS = Object.keys(FREE_CEILINGS).filter(key => key !== "shardBytes");
const DO_KEYS = METER_KEYS.filter(key => key !== "workerRequests");
const PILOT_GUARDRAILS = {
  doRequests: 3_000,
  rowsRead: 20_000,
  rowsWritten: 4_000,
  durationMilliGbSeconds: 1_000_000,
  storageBytes: 25_000_000,
};
const whole = value => Number.isSafeInteger(value) && value >= 0;
const positive = value => whole(value) && value > 0;
const check = (condition, reason) => { if (!condition) throw new Error(reason); };
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const zero = reason => ({
  status: "blocked",
  activationAuthorized: false,
  currentHeadroomVerified: false,
  maxPilotShapedReportsAsOfSnapshot: 0,
  phaseTwoModelReviewable: false,
  reason,
});

function checkedMeters(value, keys, reason, min = 0) {
  check(object(value) && keys.every(key => whole(value[key]) && value[key] >= min), reason);
  return Object.fromEntries(keys.map(key => [key, value[key]]));
}

function checkedSnapshot(value) {
  check(object(value) && value.settled === true, "unsettled-or-missing-meters");
  const at = value.at;
  const ms = typeof at === "string" ? Date.parse(at) : NaN;
  check(Number.isFinite(ms) && new Date(ms).toISOString() === at, "invalid-utc-cutoff");
  const account = checkedMeters(value.account, METER_KEYS, "invalid-account-meters");
  const namespace = checkedMeters(value.namespace, DO_KEYS, "invalid-namespace-meters");
  check(DO_KEYS.every(key => namespace[key] <= account[key]), "inconsistent-meter-scope");
  check(whole(value.workerRequests) && value.workerRequests <= account.workerRequests, "invalid-pilot-worker-meter");
  check(Array.isArray(value.shards) && value.shards.length === 16 &&
    value.shards.every(whole) && whole(value.controlBytes), "missing-physical-shards-or-control");
  const physical = value.shards.reduce((sum, bytes) => sum + bytes, value.controlBytes);
  check(whole(physical), "invalid-physical-total");
  return {
    at, ms, day: at.slice(0, 10), account, namespace,
    workerRequests: value.workerRequests, shards: value.shards.slice(),
    controlBytes: value.controlBytes, physical,
    largestObject: Math.max(value.controlBytes, ...value.shards),
  };
}

function delta(after, before) {
  check(after.day === before.day, "different-utc-quota-days");
  check(after.ms > before.ms, "unordered-phase-cutoffs");
  const account = {}, namespace = {};
  for (const key of METER_KEYS) {
    account[key] = after.account[key] - before.account[key];
    check(whole(account[key]), "account-meter-regressed");
  }
  for (const key of DO_KEYS) {
    namespace[key] = after.namespace[key] - before.namespace[key];
    check(whole(namespace[key]) && namespace[key] <= account[key], "namespace-meter-regressed-or-lagged");
  }
  const workerRequests = after.workerRequests - before.workerRequests;
  check(whole(workerRequests) && workerRequests <= account.workerRequests, "worker-meter-regressed-or-lagged");
  check(after.controlBytes >= before.controlBytes &&
    after.shards.every((bytes, index) => bytes >= before.shards[index]), "physical-storage-regressed");
  return { account, namespace, workerRequests, physical: after.physical - before.physical };
}

function checkedPhase(phase, reports, expectedWorkerRequests) {
  check(object(phase) && phase.verifiedReports === reports && phase.verifiedObjects === reports * 5 &&
    phase.integrityVerified === true && phase.failures === 0 && phase.uncertain === false &&
    (reports !== 90 || phase.sealed === true), "incomplete-or-uncertain-exact-pilot-evidence");
  const before = checkedSnapshot(phase.before), after = checkedSnapshot(phase.after);
  const costs = delta(after, before);
  const cpu = phase.cpu;
  check(object(cpu) && cpu.unsampled === true && cpu.samples === expectedWorkerRequests &&
    costs.workerRequests === expectedWorkerRequests && Number.isFinite(cpu.p95Ms) &&
    Number.isFinite(cpu.maxMs) && cpu.p95Ms >= 0 && cpu.p95Ms < 8 &&
    cpu.maxMs >= cpu.p95Ms && cpu.maxMs < 10, "worker-cpu-or-invocation-evidence-invalid");
  // Costs include all metered account traffic during each phase. Never
  // subtract a guessed baseline. Zero/nonpositive evidence cannot certify a rate.
  const rates = {};
  for (const key of METER_KEYS) {
    const measured = key === "storageBytes"
      ? Math.max(costs.account[key], costs.namespace[key], costs.physical)
      : costs.account[key]; // already verified >= namespace/worker delta
    check(positive(measured), "zero-or-missing-measured-growth");
    rates[key] = Math.ceil(measured / reports);
  }
  check(DO_KEYS.every(key => positive(costs.namespace[key])) && positive(costs.physical), "zero-or-missing-pilot-growth");
  return { before, after, costs, rates };
}

function pilotGuardrails(first, last) {
  // Operator stop thresholds, not a claim that SQLite logical rows are billed rows.
  const totals = delta(last, first);
  check(Object.entries(PILOT_GUARDRAILS).every(([key, cap]) =>
    key === "storageBytes" ? Math.max(last.physical, last.namespace.storageBytes) <= cap
      : totals.namespace[key] <= cap), "pilot-stop-threshold-exceeded");
}

function headroom(snapshot, quotas, baseline, reserve, rates) {
  const dimensions = {};
  for (const key of METER_KEYS) {
    // Account storage accounting may not include exact local physical bytes
    // yet. Use the higher reading, including other namespaces where measured.
    const used = key === "storageBytes"
      ? Math.max(snapshot.account[key], snapshot.physical + snapshot.account[key] - snapshot.namespace[key])
      : snapshot.account[key];
    check(whole(used), "invalid-account-storage-total");
    const remaining = Math.max(0, quotas[key] - used - baseline[key] - reserve[key]);
    dimensions[key] = { used, remaining, unitsPerReport: rates[key], reports: Math.floor(remaining / rates[key]) };
  }
  // Assume all additional bytes could hit the largest existing object.
  // Pilot distribution cannot justify an average-shard extrapolation.
  const remaining = Math.max(0, quotas.shardBytes - snapshot.largestObject - baseline.shardBytes - reserve.shardBytes);
  dimensions.shardBytes = {
    used: snapshot.largestObject, remaining, unitsPerReport: rates.storageBytes,
    reports: Math.floor(remaining / rates.storageBytes),
  };
  return dimensions;
}

function bound(dimensions, cap) {
  return Math.min(cap, ...Object.values(dimensions).map(dimension => dimension.reports));
}

export function reviewPilotBudget(input) {
  try {
    check(object(input) && input.schema === "abscissa-do-pilot-budget-v1" &&
      input.plan === "workers_free" && input.scopeVerified === true && input.quotasVerified === true &&
      input.allCountersIncludeFailures === true && input.datasetKind === "synthetic" &&
      typeof input.pilotSourceCommit === "string" && /^[a-f0-9]{40}$/.test(input.pilotSourceCommit) &&
      typeof input.manifestSha256 === "string" && /^[a-f0-9]{64}$/.test(input.manifestSha256), "unverified-plan-scope-or-counter-coverage");
    const keys = Object.keys(FREE_CEILINGS);
    const quotas = checkedMeters(input.quotas, keys, "invalid-quota-budget", 1);
    check(keys.every(key => quotas[key] <= FREE_CEILINGS[key]), "quota-above-free-ceiling");
    const baseline = checkedMeters(input.remainingBaseline, keys, "missing-remaining-baseline");
    const reserve = checkedMeters(input.reserve, keys, "missing-positive-reserve", 1);
    check(keys.every(key => baseline[key] <= quotas[key] && reserve[key] <= quotas[key] &&
      reserve[key] >= Math.ceil(quotas[key] / 5)), "invalid-baseline-or-reserve");
    const first = checkedPhase(input.first10, 10, 101);
    check(first.before.physical === 0 && first.before.namespace.storageBytes === 0 &&
      DO_KEYS.every(key => first.before.namespace[key] === 0) && first.before.workerRequests === 0,
      "pilot-not-started-from-empty-namespace");
    pilotGuardrails(first.before, first.after);
    if (input.remaining90 === undefined) {
      const dims = headroom(first.after, quotas, baseline, reserve, first.rates);
      // Use unsettled/unknown evidence only to block, never as permission.
      // Extrapolation is a preliminary review; phase 2 also has hard pilot caps.
      const pilotRemaining = Math.min(...Object.entries(PILOT_GUARDRAILS).map(([key, cap]) =>
        Math.floor(Math.max(0, cap - (key === "storageBytes"
          ? Math.max(first.after.physical, first.after.namespace.storageBytes)
          : first.costs.namespace[key])) / first.rates[key])));
      const additional = Math.min(bound(dims, 90), pilotRemaining);
      return {
        status: "phase-one-only",
        activationAuthorized: false,
        currentHeadroomVerified: false,
        utcQuotaDay: first.after.day,
        maxPilotShapedReportsAsOfSnapshot: 0,
        phaseTwoModelReviewable: additional >= 90,
        phaseTwoModelReports: additional,
        asOf: first.after.at,
        dimensions: dims,
      };
    }
    const second = checkedPhase(input.remaining90, 90, 902);
    const gap = delta(second.before, first.after);
    check(DO_KEYS.every(key => gap.namespace[key] === 0) && gap.workerRequests === 0 &&
      gap.physical === 0, "unexpected-interphase-pilot-activity");
    pilotGuardrails(first.before, second.after);
    const rates = Object.fromEntries(METER_KEYS.map(key => [key, Math.max(first.rates[key], second.rates[key])]));
    const dimensions = headroom(second.after, quotas, baseline, reserve, rates);
    const maximum = bound(dimensions, 1000);
    return {
      status: "two-phase-model",
      activationAuthorized: false,
      currentHeadroomVerified: false,
      utcQuotaDay: second.after.day,
      phaseTwoModelReviewable: false,
      maxPilotShapedReportsAsOfSnapshot: maximum,
      asOf: second.after.at,
      dimensions,
      limitingDimensions: [...Object.entries(dimensions).filter(([, value]) => value.reports === maximum).map(([key]) => key),
        ...(maximum === 1000 ? ["initial_wave_cap"] : [])],
    };
  } catch (error) {
    // Only fixed validation reason strings are emitted; never echo input.
    return zero(error instanceof Error && /^[a-z0-9-]+$/.test(error.message) ? error.message : "invalid-evidence");
  }
}

// Fresh, read-only wave review. Reuse the exact existing phase validation and
// meter arithmetic; a historical phase result never becomes authorization.
export function reviewFreshWaveCapacity(input, observation, now) {
  const blocked = reason => ({ status:"blocked", reason, maximum:0, activationAuthorized:false, currentHeadroomVerified:false });
  try {
    const model=reviewPilotBudget(input);
    if(model.status!=="two-phase-model") return blocked("complete-sealed-pilot-required");
    check(object(observation) && observation.scopeVerified===true && observation.quotasVerified===true &&
      observation.allCountersIncludeFailures===true && observation.pilotSourceCommit===input.pilotSourceCommit &&
      observation.manifestSha256===input.manifestSha256,"fresh-scope-unverified");
    const current=checkedSnapshot(observation.snapshot), previous=checkedSnapshot(input.remaining90.after);
    const nowMs=typeof now==="string"?Date.parse(now):NaN;
    check(Number.isFinite(nowMs)&&new Date(nowMs).toISOString()===now && current.day===now.slice(0,10) &&
      current.ms<=nowMs && nowMs-current.ms<=15*60*1000 && current.ms>previous.ms,"stale-or-invalid-fresh-snapshot");
    // The sealed pilot must remain idle, including across a UTC reset.
    check(current.controlBytes===previous.controlBytes && current.shards.every((b,i)=>b===previous.shards[i]) &&
      current.namespace.storageBytes===previous.namespace.storageBytes,"sealed-pilot-storage-changed");
    if(current.day===previous.day) {
      const gap=delta(current,previous);
      check(DO_KEYS.every(k=>gap.namespace[k]===0)&&gap.workerRequests===0,"sealed-pilot-activity");
    } else {
      check(DO_KEYS.filter(k=>k!=="storageBytes").every(k=>current.namespace[k]===0)&&current.workerRequests===0,"sealed-pilot-activity");
    }
    const keys=Object.keys(FREE_CEILINGS), quotas=checkedMeters(observation.quotas,keys,"invalid-quota-budget",1);
    check(keys.every(k=>quotas[k]<=input.quotas[k]&&quotas[k]<=FREE_CEILINGS[k]),"quota-above-verified-ceiling");
    const baseline=checkedMeters(observation.remainingBaseline,keys,"missing-remaining-baseline");
    const reserve=checkedMeters(observation.reserve,keys,"missing-positive-reserve",1);
    check(keys.every(k=>baseline[k]<=quotas[k]&&reserve[k]<=quotas[k]&&reserve[k]>=Math.ceil(quotas[k]/5)),"invalid-baseline-or-reserve");
    // Local #264/#265 results do not certify provider metering. Retain the
    // larger hosted-pilot slope and conservative local observed floors.
    // 1% exact retry, 10% revisions plus unchanged previews; no assumption
    // of candidate single-RPC savings. Ceil every rate and charge 20% extra
    // to the measured per-report slope for churn/tails.
    const floors={doRequests:22,rowsRead:27,rowsWritten:11,storageBytes:172839,workerRequests:1,durationMilliGbSeconds:1};
    const rates=Object.fromEntries(METER_KEYS.map(k=>[k,Math.max(floors[k],Math.ceil(model.dimensions[k].unitsPerReport*1.2))]));
    const dims=headroom(current,quotas,baseline,reserve,rates);
    // Repository adapter caps are smaller than hosted quota; require exact
    // current per-shard logical bytes and counts too. Pessimistically charge
    // every projected object and byte to the fullest shard for each dim.
    // Separate target archive is not the sealed 10+90 pilot. Its complete
    // current same-cutoff meters must be attested independently.
    check(observation.archiveScopeVerified===true&&observation.archiveAsOf===current.at&&
      typeof observation.archiveScopeSha256==="string"&&/^[a-f0-9]{64}$/.test(observation.archiveScopeSha256)&&
      typeof observation.pilotScopeSha256==="string"&&/^[a-f0-9]{64}$/.test(observation.pilotScopeSha256)&&
      observation.archiveScopeSha256!==observation.pilotScopeSha256&&whole(observation.archiveStorageMeterBytes)&&
      observation.archiveStorageMeterBytes<=current.account.storageBytes-current.namespace.storageBytes,
      "target-archive-scope-unverified");
    const cpu=observation.archiveCpu, cpuStart=typeof cpu?.from==="string"?Date.parse(cpu.from):NaN;
    check(object(cpu)&&cpu.asOf===current.at&&Number.isFinite(cpuStart)&&new Date(cpuStart).toISOString()===cpu.from&&cpuStart<current.ms&&current.ms-cpuStart<=30*60*1000&&cpu.archiveScopeSha256===observation.archiveScopeSha256&&
      cpu.unsampled===true&&cpu.allCountersIncludeFailures===true&&positive(cpu.samples)&&cpu.failures===0&&
      Number.isFinite(cpu.p95Ms)&&cpu.p95Ms>=0&&cpu.p95Ms<8&&Number.isFinite(cpu.maxMs)&&cpu.maxMs>=cpu.p95Ms&&cpu.maxMs<10,
      "target-cpu-observation-unverified");
    check(Array.isArray(observation.archiveShards)&&observation.archiveShards.length===16&&observation.archiveShards.every((s,i)=>object(s)&&s.name==="report-archive-v1-"+i.toString(16)&&whole(s.payloadBytes)&&whole(s.physicalBytes)&&whole(s.objectCount)&&(s.objectCount===0)===(s.payloadBytes===0)&&s.payloadBytes<=s.physicalBytes), "missing-archive-ledger");
    const maxPayload=Math.max(...observation.archiveShards.map(s=>s.payloadBytes));
    const maxCount=Math.max(...observation.archiveShards.map(s=>s.objectCount));
    const maxPhysical=Math.max(...observation.archiveShards.map(s=>s.physicalBytes));
    const targetPhysical=observation.archiveShards.reduce((n,s)=>n+s.physicalBytes,0);
    check(maxPayload<=200000000&&maxCount<=10000&&maxPhysical<=250000000&&whole(targetPhysical),"archive-ledger-inconsistent");
    // Provider account meter may lag physical target pages; add any gap
    // beyond the separately verified target meter to the pilot-adjusted total.
    dims.storageBytes.used+=Math.max(0,targetPhysical-observation.archiveStorageMeterBytes);
    dims.storageBytes.remaining=Math.max(0,quotas.storageBytes-dims.storageBytes.used-baseline.storageBytes-reserve.storageBytes);
    dims.storageBytes.reports=Math.floor(dims.storageBytes.remaining/rates.storageBytes);
    dims.shardBytes.used=Math.max(dims.shardBytes.used,maxPhysical);
    dims.shardBytes.remaining=Math.max(0,quotas.shardBytes-dims.shardBytes.used-baseline.shardBytes-reserve.shardBytes);
    dims.shardBytes.reports=Math.floor(dims.shardBytes.remaining/rates.storageBytes);
    const dimension=(used,cap,unitsPerReport)=>{const remaining=Math.max(0,cap-used-Math.ceil(cap/5));return{used,remaining,unitsPerReport,reports:Math.floor(remaining/unitsPerReport)};};
    dims.archivePayload=dimension(maxPayload,200000000,rates.storageBytes);
    dims.archivePhysical=dimension(maxPhysical,250000000,rates.storageBytes);
    // Six objects per ID reserves one new object beyond five original; it
    // is not a worst-case guarantee if all previews change.
    dims.archiveObjects=dimension(maxCount,10000,6);
    const maximum=bound(dims,1000);
    return { status:"review-only", asOf:current.at, utcQuotaDay:current.day,
      maximum, dimensions:dims, limitingDimensions:[...Object.keys(dims).filter(k=>dims[k].reports===maximum),...(maximum===1000?["initial_wave_cap"]:[])], activationAuthorized:false,currentHeadroomVerified:false,archiveScopeSha256:observation.archiveScopeSha256,
      hostedSingleRpcSavingsAssumed:false };
  } catch(error) { return blocked(error instanceof Error&&/^[a-z0-9-]+$/.test(error.message)?error.message:"invalid-evidence"); }
}

export function runPilotBudgetCli(raw) {
  try {
    if (Buffer.byteLength(raw, "utf8") > 128 * 1024) return zero("oversize-evidence");
    return reviewPilotBudget(JSON.parse(raw));
  } catch {
    return zero("invalid-json");
  }
}

export function readPilotBudgetStdin() {
  const limit = 128 * 1024;
  const input = Buffer.alloc(limit + 1);
  let size = 0;
  while (size <= limit) {
    const count = readSync(0, input, size, input.length - size, null);
    if (count === 0) break;
    size += count;
  }
  return size > limit ? zero("oversize-evidence") : runPilotBudgetCli(input.subarray(0, size).toString("utf8"));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let result;
  try { result = readPilotBudgetStdin(); } catch { result = zero("input-read-failed"); }
  console.log(JSON.stringify(result, null, 2));
  if (result.status === "blocked") process.exitCode = 1;
}
