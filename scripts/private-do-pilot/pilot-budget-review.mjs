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
