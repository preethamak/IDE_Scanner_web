import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const harness = vi.hoisted(() => ({
  context: vi.fn(),
  catalog: vi.fn(),
  product: vi.fn(),
  supabase: vi.fn(() => { throw new Error("Compatibility provider must not be accessed"); }),
  dispatch: vi.fn(() => { throw new Error("Existing scanner workflow must not be dispatched"); }),
}));
vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: harness.context }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ unstable_cache: (fn: unknown) => fn }));
vi.mock("@/lib/supabase", () => ({ publicDb: harness.supabase, serviceDb: harness.supabase, userDb: harness.supabase }));
vi.mock("@/lib/supabaseServer", () => ({ serverDb: harness.supabase }));
vi.mock("@/lib/supabaseRuntime", () => ({ runtimeSupabase: harness.supabase, runtimeServiceDb: harness.supabase }));
vi.mock("@/lib/cloudflareGithubDispatch", () => ({ dispatchGithubDeepScan: harness.dispatch }));
vi.mock("@/lib/cloudflareRegistry", () => ({
  getCloudflareRegistryProduct: harness.product,
  getCloudflareRegistryCatalogExtension: vi.fn(async () => null),
  getCloudflareRegistryExtensionMetadata: vi.fn(async () => ({ source: "legacy", metadata: null })),
  getCloudflareRegistrySection: harness.catalog,
}));
vi.mock("@/lib/publicRegistrySnapshot", () => ({
  getPublicRegistrySnapshot: vi.fn(async () => null), getPublicRegistryProduct: vi.fn(async () => null),
}));
vi.mock("@/lib/cloudflareReportObjectBucket", () => ({ reportObjectBucket: () => undefined, writableReportObjectBucket: () => undefined }));
vi.mock("@/lib/admin/reportNotices", () => ({ attachReportNotice: async (product: unknown) => product, reportNotice: async () => null }));
vi.mock("@/lib/scanIngest", () => ({
  incompleteArtifactReason: harness.supabase, ingestScanBundle: harness.supabase,
}));

import { POST as enqueue } from "@/app/api/internal/scan-jobs/enqueue/route";
import { POST as claim } from "@/app/api/internal/scan-jobs/claim/route";
import { POST as callback } from "@/app/api/internal/scan-results/route";
import { POST as publicIntake, GET as publicProgress } from "@/app/api/deep-scans/route";
import { GET as jobProgress } from "@/app/api/deep-scans/[id]/route";
import { GET as exactReport } from "@/app/api/extensions/[id]/versions/[version]/scans/[scanId]/route";
import { privateDb, sessionHash } from "./cloudflarePrivate";
import { dispatchCloudflareDeepScan, saveCloudflareScanResult, failCloudflareScan } from "./cloudflareDeepScan";
import { getDeepScanHealth } from "./deepScanHealth";

type Value = string | number | null;
type Row = Record<string, Value>;
type FixtureDb = {
  exec(sql: string): void;
  close(): void;
  prepare(sql: string): { get(...values: Value[]): Row | undefined; all(...values: Value[]): Row[]; run(...values: Value[]): { changes: number } };
};
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: new (name: string) => FixtureDb };
const migrations = ["0003_private_guardrails.sql", "0005_guest_deep_scan_trials.sql", "0011_scan_runner_status.sql",
  "0012_scan_publication_releases.sql", "0013_publication_accuracy_gate.sql", "0014_scan_report_previews.sql", "0015_scan_report_chunks.sql"];
const ts = "2026-12-01T00:00:00.000Z";
const artifactSha = "d".repeat(64);
const build = "a".repeat(40);
const generation = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const previousGeneration = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const previousJob = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";
const legacyJob = "bbbbbbbb-1111-4111-8111-bbbbbbbbbbbb";
const runnerSecret = "fixture-runner-only";
const callbackSecret = "fixture-callback-only";
const extension = "publisher.extension";
const memberToken = "gr_fixture-member-not-real";
const otherToken = "gr_fixture-other-not-real";
const origin = "https://testui.abscissa.dev";
const fixtureAttempt = { attempt_count: 1, runner_id: "fixture-runner", github_run_id: 7, scanner_build: build };
let beforeNextBatch: (() => Promise<void>) | undefined;

let current: FixtureDb, previous: FixtureDb, legacy: FixtureDb, env: Record<string, unknown>;
let previousHandle: ReturnType<typeof asD1>, legacyHandle: ReturnType<typeof asD1>, currentHandle: ReturnType<typeof asD1>;

function db() {
  const fixture = new DatabaseSync(":memory:");
  fixture.exec("PRAGMA foreign_keys=ON");
  for (const name of migrations) fixture.exec(readFileSync(new URL(`../d1/migrations/${name}`, import.meta.url), "utf8"));
  return fixture;
}
function asD1(fixture: FixtureDb) {
  const prepare = vi.fn((sql: string) => {
    const bind = (...values: Value[]) => ({
      first: async () => fixture.prepare(sql).get(...values) ?? null,
      all: async () => ({ results: fixture.prepare(sql).all(...values) }),
      run: async () => ({ success: true, results: [], meta: { changes: fixture.prepare(sql).run(...values).changes } }),
    });
    return { bind, ...bind() };
  });
  return { prepare, batch: vi.fn(async (statements: { run(): Promise<unknown> }[]) => {
    if (fixture === current && beforeNextBatch) {
      const hook = beforeNextBatch; beforeNextBatch = undefined; await hook();
    }
    fixture.exec("BEGIN");
    try {
      const result = [];
      for (const statement of statements) result.push(await statement.run());
      fixture.exec("COMMIT");
      return result;
    } catch (error) { fixture.exec("ROLLBACK"); throw error; }
  }) };
}
const isolatedOtherBinding = () => ({ prepare: vi.fn(() => { throw Error("Unexpected other binding"); }), batch: vi.fn(() => { throw Error("Unexpected other binding"); }) });
function user(fixture: FixtureDb, id: string, subject: string, token?: string) {
  fixture.prepare("INSERT INTO app_users(id,email,provider_subject,created_at,updated_at) VALUES(?,?,?,?,?)").run(id, id + "@fixture.invalid", subject, ts, ts);
  if (token) fixture.prepare("INSERT INTO app_sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)").run(sessionHash(token), id, "2099-01-01T00:00:00.000Z", ts);
}
function archiveReport(fixture: FixtureDb, job: string, scan: string, owner: string) {
  fixture.prepare("INSERT INTO app_scan_jobs(id,extension_id,version,scan_purpose,status,expected_scanner_build,created_at,updated_at) VALUES(?,?,?,'user_request','complete',?,?,?)").run(job, extension, "1.0.0", build, ts, ts);
  fixture.prepare("INSERT INTO app_scan_job_subscribers(job_id,user_id,created_at) VALUES(?,?,?)").run(job, owner, ts);
  fixture.prepare("INSERT INTO app_scan_reports(scan_id,job_id,extension_id,version,artifact_sha256,report_json,created_at) VALUES(?,?,?,?,?,?,?)").run(scan, job, extension, "1.0.0", artifactSha, JSON.stringify(validBundle()), ts);
}
function validBundle() {
  return {
    metadata: {
      schema_version: "2.3",
      profile: "deep",
      scanner_version: "engine-1",
      scanner_build: build,
      ruleset_version: "rules-1",
      policy_version: "3.0.0",
      intelligence_snapshot: {
        dynamic_sandbox: {
          status: "executed",
          execution: "controlled-bubblewrap",
          runtime_policy: "capability-gated-v1",
          executed: true,
          external_syscall_trace: false,
          external_syscall_trace_available: true,
        },
        extension_advisories: {
          status: "completed",
          snapshot_version: "2026-09-22.1",
          sha256: "e".repeat(64),
        },
        registry: {
          sha256: "c".repeat(64),
          payload: { findings: [], errors: [] },
        },
      },
    },
    extensions: [{
      extension_id: "publisher.extension",
      version: "1.0.0",
      score_schema_version: "2",
      analysis_status: "complete",
      decision: "allow",
      artifact_identity: { extension_id: "publisher.extension", version: "1.0.0", sha256: artifactSha },
      analysis_coverage: {
        status: "complete",
        executable_file_coverage_percent: 100,
        required_providers_complete: true,
          providers: {
            dynamic_sandbox: {
            status: "not-applicable",
            execution: "policy-gated",
            executed: false,
            required: false,
            policy: "capability-gated-v1",
              external_syscall_trace: false,
            },
            extension_advisories: {
              status: "completed",
              required: true,
              snapshot_version: "2026-09-22.1",
              sha256: "e".repeat(64),
            },
          },
      },
    }],
  };
}

function jobRequest(body: Record<string, unknown>, authorized = true, requestOrigin = origin) {
  return new Request(requestOrigin + "/api/internal/scan-jobs", {
    method: "POST", headers: { Authorization: "Bearer " + (authorized ? runnerSecret : "bad"), "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
function signedCallback(body: Record<string, unknown>, signed = true, requestOrigin = origin) {
  const bytes = JSON.stringify(body);
  return new Request(requestOrigin + "/api/internal/scan-results", {
    method: "POST", headers: { "Content-Type": "application/json", "x-ide-scanner-signature": signed ? createHmac("sha256", callbackSecret).update(bytes).digest("hex") : "bad" },
    body: bytes,
  });
}
const canonicalJob = { extension_id: extension, version: "1.0.0", scan_purpose: "public_intelligence", registry: "vs-marketplace", scanner_build: build, target_platform: "universal" };
function providerRequest(job = canonicalJob) {
  return { extension_id: job.extension_id.toLowerCase(), version: job.version, registry: job.registry, target_platform: job.target_platform };
}
function claimInput(jobId?: string) { return { runner_id: "fixture-runner", github_sha: build, github_run_id: 7, ...(jobId ? { job_id: jobId } : {}) }; }
function exactRead(scanId: string, token?: string) {
  return exactReport(new Request(origin + "/api/report", { headers: token ? { Authorization: "Bearer " + token } : undefined }), {
    params: Promise.resolve({ id: extension, version: "1.0.0", scanId }),
  });
}
function count(fixture: FixtureDb, table: "app_scan_jobs" | "app_scan_reports" | "app_scan_job_events") {
  return fixture.prepare("SELECT count(*) AS n FROM " + table).get()?.n;
}
function snapshot(fixture: FixtureDb) {
  return {
    jobs: fixture.prepare("SELECT * FROM app_scan_jobs ORDER BY id").all(),
    providerIdentities: fixture === current ? fixture.prepare("SELECT * FROM app_fresh_scan_job_identity ORDER BY job_id").all() : [],
    reports: fixture.prepare("SELECT * FROM app_scan_reports ORDER BY scan_id").all(),
    chunks: fixture.prepare("SELECT * FROM app_scan_report_chunks ORDER BY scan_id,chunk_index").all(),
    previews: fixture.prepare("SELECT * FROM app_scan_report_previews ORDER BY scan_id,path").all(),
    event: fixture.prepare("SELECT * FROM app_scan_job_events ORDER BY id").all(),
    runner: fixture.prepare("SELECT * FROM app_scan_runner_status ORDER BY id").all(),
  };
}
let previousSnapshot: ReturnType<typeof snapshot>, legacySnapshot: ReturnType<typeof snapshot>;
beforeEach(() => {
  beforeNextBatch = undefined;
  current = db(); previous = db(); legacy = db();
  current.exec(readFileSync(new URL("../d1/fresh-scan-generation/provider-job-identity-rehearsal.sql", import.meta.url), "utf8"));
  user(current, "member", "member-subject", memberToken);
  user(current, "other", "other-subject", otherToken);
  user(previous, "previous-member", "member-subject");
  user(legacy, "legacy-member", "member-subject");
  archiveReport(previous, previousJob, "previous-scan", "previous-member");
  archiveReport(legacy, legacyJob, "legacy-scan", "legacy-member");
  // An actual historical writer job must not be claimable through current.
  previous.prepare("INSERT INTO app_scan_jobs(id,extension_id,version,scan_purpose,status,expected_scanner_build,created_at,updated_at) VALUES('cccccccc-1111-4111-8111-cccccccccccc',?,?,'user_request','queued',?,?,?)").run(extension,"0.9.0",build,ts,ts);
  previousSnapshot = snapshot(previous); legacySnapshot = snapshot(legacy);
  previous.exec("PRAGMA query_only=ON"); legacy.exec("PRAGMA query_only=ON");
  currentHandle = asD1(current); previousHandle = asD1(previous); legacyHandle = asD1(legacy);
  env = {
    ABSCISSA_FRESH_SCAN_GENERATION: "1", ABSCISSA_SCAN_GENERATION_ID: generation, NEXT_PUBLIC_SITE_URL: origin,
    ABSCISSA_SCAN_DATA: currentHandle, ABSCISSA_PREVIOUS_SCAN_DATA: previousHandle, ABSCISSA_LEGACY_SCAN_DATA: legacyHandle,
    ABSCISSA_REGISTRY: isolatedOtherBinding(), ABSCISSA_AGENT_DATA: isolatedOtherBinding(),
    SCAN_RUNNER_SECRET: runnerSecret, SCAN_CALLBACK_SECRET: callbackSecret,
    MULTI_SCAN_ENABLED: "false", ABSCISSA_PREPARED_REPORT_OBJECT_WRITES: "0",
  };
  harness.context.mockReset().mockImplementation(() => ({ env }));
  harness.supabase.mockClear(); harness.dispatch.mockClear();
  harness.product.mockReset().mockImplementation(async (id: string) => id === extension ? { extension: { id } } : null);
  const fixtureIds = [extension, "fixture.extra", ...["publisher", "partial", "race"].flatMap(prefix => Array.from({ length: 10 }, (_, i) => "fixture." + prefix + "-" + i))];
  harness.catalog.mockReset().mockImplementation(async (section: string) => section === "catalog" ? { catalog: fixtureIds.map(id => ({ id })) } : null);
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("No remote requests in offline generation rehearsal"); }));
});
afterEach(() => {
  expect(snapshot(previous)).toEqual(previousSnapshot);
  expect(snapshot(legacy)).toEqual(legacySnapshot);
  expect(harness.supabase).not.toHaveBeenCalled();
  expect(harness.dispatch).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  current.close(); previous.close(); legacy.close();
  vi.unstubAllEnvs(); vi.unstubAllGlobals();
});

describe("fresh scan generation through actual authenticated route entry points (offline only)", () => {
  it("creates and claims canonical work but blocks unproven success without mutating report storage", async () => {
    const created = await enqueue(jobRequest({ jobs: [canonicalJob], scan_generation: generation }));
    expect(created.status).toBe(200);
    const queued = await created.json();
    expect(queued).toMatchObject({ scan_generation: generation, jobs: [{ extension_id: extension, version: "1.0.0", status: "queued" }] });
    const job = queued.jobs[0].id;
    expect(count(current, "app_scan_jobs")).toBe(1);
    const notClaimed = await callback(signedCallback({ job_id: job, scan_generation: generation, scan_attempt: fixtureAttempt, provider_request: providerRequest(), bundle: validBundle() }));
    expect(notClaimed.status).toBe(409);
    expect(await notClaimed.json()).toMatchObject({ code: "scan_job_not_claimed" });
    const beforeClaim = snapshot(current);
    const staleClaim = await claim(jobRequest({ ...claimInput(job), scan_generation: previousGeneration }));
    expect(staleClaim.status).toBe(409);
    expect(JSON.stringify(await staleClaim.json())).not.toContain(generation);
    expect(snapshot(current)).toEqual(beforeClaim);
    const claimed = await claim(jobRequest({ ...claimInput(job), scan_generation: generation }));
    expect(claimed.status).toBe(200);
    expect(await claimed.json()).toMatchObject({ id: job, extension_id: extension, version: "1.0.0", scan_generation: generation, scan_attempt: fixtureAttempt, callback_url: origin + "/api/internal/scan-results" });
    const beforeCallback = snapshot(current);
    for (const wrongGeneration of [undefined, previousGeneration, generation.toUpperCase()]) {
      const mismatch = await callback(signedCallback({ job_id: job, scan_generation: wrongGeneration, error: "stale generation" }));
      expect(mismatch.status).toBe(409);
      expect(await mismatch.json()).toMatchObject({ code: "scan_generation_mismatch" });
      expect(snapshot(current)).toEqual(beforeCallback);
    }
    const success = { job_id: job, scan_generation: generation, scan_attempt: fixtureAttempt, provider_request: providerRequest(), bundle: validBundle() };
    for (const invalid of [undefined, null, { ...providerRequest(), registry: "openvsx" }, { ...providerRequest(), version: "2.0.0" },
      { ...providerRequest(), target_platform: "linux-x64" }, { ...providerRequest(), extension_id: extension.toUpperCase() },
      { ...providerRequest(), extra: true }]) {
      expect((await callback(signedCallback({ ...success, provider_request: invalid }))).status).toBe(409);
      expect(snapshot(current)).toEqual(beforeCallback);
    }
    expect((await callback(signedCallback(success))).status).toBe(503);
    const successFence = { attempt: fixtureAttempt, bodySha256: artifactSha, providerRequest: { ...providerRequest(), registry: "vs-marketplace" as const } };
    await expect(saveCloudflareScanResult(job, validBundle(), undefined, successFence)).rejects.toThrow();
    await expect(failCloudflareScan(job, "not a failure receipt", successFence)).rejects.toThrow();
    const selfAsserted = validBundle();
    Object.assign(selfAsserted.extensions[0].artifact_identity, { original_registry_artifact: true, registry: "vs-marketplace" });
    expect((await callback(signedCallback({ ...success, bundle: selfAsserted }))).status).toBe(503);
    expect(snapshot(current)).toEqual(beforeCallback);
    expect((await callback(signedCallback({ ...success, error: "ambiguous result" }))).status).toBe(409);
    expect(snapshot(current)).toEqual(beforeCallback);
    expect(await (await callback(signedCallback({ job_id: job, scan_generation: generation, scan_attempt: fixtureAttempt, error: "fixture failure" }))).json()).toEqual({ status: "failed" });
  });

  it("rehearses ten distinct jobs through real routes with bounded, exact terminal accounting", async () => {
    // A synthetic rehearsal is not acquisition proof, publication, or a
    // hosted capacity measurement. Never dispatch the external scanner.
    const jobs = Array.from({ length: 10 }, (_, i) => ({
      ...canonicalJob, extension_id: "fixture.publisher-" + i,
    }));
    const admission = { jobs, scan_generation: generation };
    const initial = snapshot(current);
    for (const response of [
      await enqueue(jobRequest(admission, false)),
      await enqueue(jobRequest(admission, true, "https://abscissa.dev")),
      await enqueue(jobRequest({ ...admission, scan_generation: previousGeneration })),
    ]) expect([401, 409]).toContain(response.status);
    expect(snapshot(current)).toEqual(initial);

    const queued = await enqueue(jobRequest(admission));
    expect(harness.catalog).toHaveBeenCalledTimes(1);
    expect(harness.product).not.toHaveBeenCalled();
    expect(queued.status).toBe(200);
    const result = await queued.json();
    expect(result.scan_generation).toBe(generation);
    expect(result.jobs).toHaveLength(10);
    expect(new Set(result.jobs.map((j: { id: string }) => j.id)).size).toBe(10);
    expect(result.jobs.map((j: { extension_id: string }) => j.extension_id)).toEqual(jobs.map(j => j.extension_id));
    expect(count(current, "app_scan_jobs")).toBe(10);
    // Simulate a duplicate admission before any claims. Only exact queued
    // jobs may be reused. Never retry an uncertain write automatically.
    const duplicate = await enqueue(jobRequest(admission));
    expect(duplicate.status).toBe(200);
    const dedup = await duplicate.json();
    expect(dedup.jobs.map((j: { id: string }) => j.id)).toEqual(result.jobs.map((j: { id: string }) => j.id));
    expect(dedup.jobs.every((j: { deduplicated: boolean }) => j.deduplicated)).toBe(true);
    expect(count(current, "app_scan_jobs")).toBe(10);

    let blockedSuccess = 0;
    for (let i = 0; i < jobs.length; i++) {
      const job = result.jobs[i].id;
      const input = { ...claimInput(job), runner_id: "fixture-runner-" + i, scan_generation: generation };
      const claimed = await claim(jobRequest(input));
      expect(claimed.status).toBe(200);
      const receipt = await claimed.json();
      expect(receipt).toMatchObject({
        id: job, extension_id: jobs[i].extension_id, version: jobs[i].version,
        scan_generation: generation, callback_url: origin + "/api/internal/scan-results",
        scan_attempt: { ...fixtureAttempt, runner_id: input.runner_id },
      });
      const running = snapshot(current);
      const bundle = validBundle();
      bundle.extensions[0].extension_id = jobs[i].extension_id;
      bundle.extensions[0].artifact_identity.extension_id = jobs[i].extension_id;
      const success = i < 8;
      const payload = {
        job_id: job, scan_generation: generation, scan_attempt: receipt.scan_attempt,
        ...(success ? { bundle, provider_request: providerRequest(jobs[i]) } : { error: "synthetic failure" }),
      };
      // An attempt for a different runner cannot commit this job.
      const wrong = await callback(signedCallback({
        ...payload, scan_attempt: { ...receipt.scan_attempt, runner_id: "wrong-runner" },
      }));
      expect(wrong.status).toBe(409);
      expect(snapshot(current)).toEqual(running);
      const response = await callback(signedCallback(payload));
      if (success) {
        expect(response.status).toBe(503);
        expect(snapshot(current)).toEqual(running);
        expect((await callback(signedCallback(payload))).status).toBe(503);
        blockedSuccess++;
      } else {
        expect(response.status).toBe(200);
        const terminal = await response.json();
        expect(terminal).toEqual({ status: "failed" });
        const committed = snapshot(current);
        expect(await (await callback(signedCallback(payload))).json()).toEqual(terminal);
        expect(snapshot(current)).toEqual(committed);
      }
    }
    expect(blockedSuccess).toBe(8);
    expect(current.prepare("SELECT status,COUNT(*) AS n FROM app_scan_jobs GROUP BY status ORDER BY status").all()).toEqual([
      { status: "failed", n: 2 }, { status: "running", n: 8 },
    ]);
    expect(count(current, "app_scan_reports")).toBe(0);
    expect(current.prepare("SELECT COUNT(*) AS n FROM app_scan_publication_release_reports").get()?.n).toBe(0);
    expect((await claim(jobRequest({ ...claimInput(), scan_generation: generation }))).status).toBe(204);
    expect(previousHandle.batch).not.toHaveBeenCalled();
    expect(legacyHandle.batch).not.toHaveBeenCalled();
  });

  it("admits independent provider/platform slots and claims their persisted identity, not a provider-less orphan", async () => {
    const jobs = [canonicalJob, { ...canonicalJob, registry: "openvsx" }, { ...canonicalJob, target_platform: "linux-x64" }];
    const pristine = snapshot(current);
    for (const invalid of [{ ...canonicalJob, registry: undefined }, { ...canonicalJob, target_platform: undefined },
      { ...canonicalJob, registry: "openvsx", target_platform: "linux-x64" }]) {
      expect((await enqueue(jobRequest({ jobs: [canonicalJob, invalid], scan_generation: generation }))).status).toBe(400);
    }
    expect(snapshot(current)).toEqual(pristine);
    const created = await enqueue(jobRequest({ jobs, scan_generation: generation }));
    expect(created.status).toBe(200);
    const rows = (await created.json()).jobs;
    expect(new Set(rows.map((row: { id: string }) => row.id)).size).toBe(3);
    expect(snapshot(current).providerIdentities).toHaveLength(3);
    const replay = await enqueue(jobRequest({ jobs, scan_generation: generation }));
    expect(replay.status).toBe(200);
    expect((await replay.json()).jobs.map((row: { id: string }) => row.id)).toEqual(rows.map((row: { id: string }) => row.id));
    const orphan = "cccccccc-2222-4222-8222-cccccccccccc";
    current.prepare("INSERT INTO app_scan_jobs(id,extension_id,version,scan_purpose,status,expected_scanner_build,target_platform,created_at,updated_at) VALUES(?,?,?,'public_intelligence','queued',?,?,?,?)")
      .run(orphan,"fixture.extra","1.0.0",build,"universal",ts,ts);
    expect((await claim(jobRequest({ ...claimInput(orphan), scan_generation: generation }))).status).toBe(204);
    const automatic = await claim(jobRequest({ ...claimInput(), scan_generation: generation }));
    expect(automatic.status).toBe(200);
    const selected = await automatic.json();
    const autoIndex = rows.findIndex((row: { id: string }) => row.id === selected.id);
    expect(autoIndex).toBeGreaterThanOrEqual(0);
    expect(selected).toMatchObject({ registry: jobs[autoIndex].registry, target_platform: jobs[autoIndex].target_platform });
    for (let i = 0; i < jobs.length; i++) {
      if (i === autoIndex) continue;
      const claimed = await claim(jobRequest({ ...claimInput(rows[i].id), scan_generation: generation }));
      expect(claimed.status).toBe(200);
      expect(await claimed.json()).toMatchObject({ id: rows[i].id, registry: jobs[i].registry, target_platform: jobs[i].target_platform, extension_id: extension });
    }
    expect((await claim(jobRequest({ ...claimInput(), scan_generation: generation }))).status).toBe(204);
    expect(current.prepare("SELECT status FROM app_scan_jobs WHERE id=?").get(orphan)).toMatchObject({ status: "queued" });
  });

  it("rolls back the parent and earlier sidecars if a later sidecar write fails", async () => {
    const before = snapshot(current);
    current.exec("CREATE TRIGGER fixture_abort_sidecar BEFORE INSERT ON app_fresh_scan_job_identity WHEN NEW.registry='openvsx' BEGIN SELECT RAISE(ABORT,'synthetic sidecar failure'); END;");
    expect((await enqueue(jobRequest({ jobs: [canonicalJob, { ...canonicalJob, registry: "openvsx" }], scan_generation: generation }))).status).toBe(503);
    expect(snapshot(current)).toEqual(before);
  });

  it("fails closed on absent or ambiguous catalog identity without hydrating a report", async () => {
    const pristine = snapshot(current);
    harness.catalog.mockResolvedValueOnce(null);
    expect((await enqueue(jobRequest({ jobs: [canonicalJob], scan_generation: generation }))).status).toBe(503);
    harness.catalog.mockResolvedValueOnce({ catalog: [{ id: extension }, { id: extension.toUpperCase() }] });
    expect((await enqueue(jobRequest({ jobs: [canonicalJob], scan_generation: generation }))).status).toBe(503);
    expect(snapshot(current)).toEqual(pristine);
    expect(harness.product).not.toHaveBeenCalled();
  });

  it("rolls back all jobs and their creation events on a sixth-insert failure", async () => {
    const jobs = Array.from({ length: 10 }, (_, i) => ({
      ...canonicalJob, extension_id: "fixture.partial-" + i,
    }));
    const pristine = snapshot(current);
    current.exec("CREATE TRIGGER fixture_abort_sixth BEFORE INSERT ON app_scan_jobs WHEN NEW.extension_id='fixture.partial-5' BEGIN SELECT RAISE(ABORT,'synthetic admission failure'); END;");
    const result = await enqueue(jobRequest({ jobs, scan_generation: generation }));
    expect(result.status).toBe(503);
    expect(snapshot(current)).toEqual(pristine);
  });

  it("rejects duplicate input before writes and a concurrent admission before partial commit", async () => {
    const jobs = Array.from({ length: 10 }, (_, i) => ({
      ...canonicalJob, extension_id: "fixture.race-" + i,
    }));
    const pristine = snapshot(current);
    expect((await enqueue(jobRequest({ jobs: [jobs[0], { ...jobs[0], extension_id: jobs[0].extension_id.toUpperCase() }], scan_generation: generation }))).status).toBe(503);
    expect(snapshot(current)).toEqual(pristine);
    const competitor = "cccccccc-2222-4222-8222-cccccccccccc";
    let raced: ReturnType<typeof snapshot> | undefined;
    beforeNextBatch = async () => {
      current.prepare("INSERT INTO app_scan_jobs(id,extension_id,version,scan_purpose,status,expected_scanner_build,target_platform,created_at,updated_at) VALUES(?,?,?,'public_intelligence','queued',?,?,?,?)")
        .run(competitor,jobs[5].extension_id,jobs[5].version,build,"universal",ts,ts);
      raced = snapshot(current);
    };
    const result = await enqueue(jobRequest({ jobs, scan_generation: generation }));
    expect(result.status).toBe(503);
    expect(raced).toBeDefined();
    expect(snapshot(current)).toEqual(raced);
  });

  it("rejects a conflicting active build and a terminal dedup turnover without creating partial work", async () => {
    const jobs = [canonicalJob, { ...canonicalJob, extension_id: "fixture.extra" }];
    const original = await enqueue(jobRequest({ jobs: [canonicalJob], scan_generation: generation }));
    expect(original.status).toBe(200);
    const existing = (await original.json()).jobs[0].id;
    const queued = snapshot(current);
    expect((await enqueue(jobRequest({ jobs: [{ ...canonicalJob, scanner_build: "c".repeat(40) }, jobs[1]], scan_generation: generation }))).status).toBe(503);
    expect(snapshot(current)).toEqual(queued);
    let raced: ReturnType<typeof snapshot> | undefined;
    beforeNextBatch = async () => {
      current.prepare("UPDATE app_scan_jobs SET status='complete' WHERE id=?").run(existing);
      raced = snapshot(current);
    };
    expect((await enqueue(jobRequest({ jobs, scan_generation: generation }))).status).toBe(503);
    expect(raced).toBeDefined();
    expect(snapshot(current)).toEqual(raced);
    expect(count(current, "app_scan_jobs")).toBe(1);
  });

  for (const workerFailure of [true]) {
    it("atomically rejects an obsolete " + (workerFailure ? "failure" : "result") + " after pre-read and before its actual batch", async () => {
      const created = await enqueue(jobRequest({ jobs: [canonicalJob], scan_generation: generation }));
      const job = (await created.json()).jobs[0].id;
      const initial = await claim(jobRequest({ ...claimInput(job), scan_generation: generation }));
      expect(initial.status).toBe(200);
      const firstAttempt = (await initial.json()).scan_attempt;
      expect(firstAttempt).toEqual(fixtureAttempt);

      // Force a deterministic time-of-check/time-of-use race: all callback
      // admission and result preparation reads have already returned. Requeue
      // the job as a fixture-only recovery action, then invoke the real claim
      // handler before the old callback's terminal transaction begins.
      let successor: typeof fixtureAttempt | undefined;
      let successorSnapshot: ReturnType<typeof snapshot> | undefined;
      beforeNextBatch = async () => {
        current.prepare("UPDATE app_scan_jobs SET status='queued',lifecycle_stage='queued' WHERE id=?").run(job);
        const claimed = await claim(jobRequest({ ...claimInput(job), runner_id: "fixture-successor", github_run_id: 8, scan_generation: generation }));
        expect(claimed.status).toBe(200);
        successor = (await claimed.json()).scan_attempt;
        successorSnapshot = snapshot(current);
      };
      const bundle = validBundle();
      Object.assign(bundle.metadata, { fixture_padding: "x".repeat(210000) });
      Object.assign(bundle.extensions[0], { artifact_inventory: { source_previews: [{ path: "src/index.js", content: "const example = true;" }] } });
      const stale = { job_id: job, scan_generation: generation, scan_attempt: firstAttempt, ...(workerFailure ? { error: "late worker failure" } : { bundle }) };
      const response = await callback(signedCallback(stale));
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ code: "scan_attempt_mismatch" });
      expect(successor).toEqual({ ...fixtureAttempt, attempt_count: 2, runner_id: "fixture-successor", github_run_id: 8 });
      expect(snapshot(current)).toEqual(successorSnapshot);
      expect(count(current, "app_scan_reports")).toBe(0);
      // Test the other old-attempt terminal path too, then succeed with the
      // actual new claim. The stale response never reveals the report ID.
      expect((await callback(signedCallback({ job_id: job, scan_generation: generation, scan_attempt: firstAttempt, ...(workerFailure ? { bundle, provider_request: providerRequest() } : { error: "late failure" }) }))).status).toBe(409);
      expect(snapshot(current)).toEqual(successorSnapshot);
      const fresh = { job_id: job, scan_generation: generation, scan_attempt: successor, error: "new worker failure" };
      expect(await (await callback(signedCallback(fresh))).json()).toEqual({ status: "failed" });
      const terminal = snapshot(current);
      expect(terminal.chunks).toHaveLength(0);
      expect(terminal.previews).toHaveLength(0);
      expect(await (await callback(signedCallback(fresh))).json()).toEqual({ status: "failed" });
      expect((await callback(signedCallback(stale))).status).toBe(409);
      expect(snapshot(current)).toEqual(terminal);
    });
  }

  it("blocks fresh report, chunks, previews and receipt before any successful result transaction", async () => {
    const created = await enqueue(jobRequest({ jobs: [canonicalJob], scan_generation: generation }));
    const job = (await created.json()).jobs[0].id;
    const claimed = await claim(jobRequest({ ...claimInput(job), scan_generation: generation }));
    const attempt = (await claimed.json()).scan_attempt;
    const running = snapshot(current);
    current.exec("CREATE TRIGGER fixture_abort_result_receipt BEFORE INSERT ON app_scan_job_events WHEN NEW.event_type='result_published' BEGIN SELECT RAISE(ABORT,'fixture receipt write failed'); END;");
    const bundle = validBundle();
    Object.assign(bundle.metadata, { fixture_padding: "x".repeat(210000) });
    Object.assign(bundle.extensions[0], { artifact_inventory: { source_previews: [{ path: "src/index.js", content: "const example = true;" }] } });
    const payload = { job_id: job, scan_generation: generation, scan_attempt: attempt, provider_request: providerRequest(), bundle };
    expect((await callback(signedCallback(payload))).status).toBe(503);
    expect(snapshot(current)).toEqual(running);
    current.exec("DROP TRIGGER fixture_abort_result_receipt");
    expect((await callback(signedCallback(payload))).status).toBe(503);
    expect(snapshot(current)).toEqual(running);
  });

  it("rejects a signed terminal failure for a provider-less running orphan", async () => {
    const orphan = "cccccccc-2222-4222-8222-cccccccccccc";
    current.prepare("INSERT INTO app_scan_jobs(id,extension_id,version,scan_purpose,status,expected_scanner_build,target_platform,runner_id,github_run_id,attempt_count,created_at,updated_at) VALUES(?,?,?,'public_intelligence','running',?,?,?,?,?,?,?)")
      .run(orphan,extension,"1.0.0",build,"universal",fixtureAttempt.runner_id,fixtureAttempt.github_run_id,fixtureAttempt.attempt_count,ts,ts);
    const running = snapshot(current);
    expect((await callback(signedCallback({ job_id: orphan, scan_generation: generation, scan_attempt: fixtureAttempt, error: "orphan failure" }))).status).toBe(409);
    expect(snapshot(current)).toEqual(running);
  });

  it("rolls back the failure receipt if the terminal job update aborts", async () => {
    const created = await enqueue(jobRequest({ jobs: [canonicalJob], scan_generation: generation }));
    const job = (await created.json()).jobs[0].id;
    const claimed = await claim(jobRequest({ ...claimInput(job), scan_generation: generation }));
    const attempt = (await claimed.json()).scan_attempt;
    const running = snapshot(current);
    current.exec("CREATE TRIGGER fixture_abort_failure BEFORE UPDATE ON app_scan_jobs WHEN NEW.status='failed' BEGIN SELECT RAISE(ABORT,'fixture terminal write failed'); END;");
    const payload = { job_id: job, scan_generation: generation, scan_attempt: attempt, error: "fixture worker failure" };
    expect((await callback(signedCallback(payload))).status).toBe(503);
    expect(snapshot(current)).toEqual(running);
    current.exec("DROP TRIGGER fixture_abort_failure");
    expect((await callback(signedCallback(payload))).status).toBe(200);
    expect(snapshot(current).jobs[0].status).toBe("failed");
  });

  it("requires a complete exact attempt, rejects wrong identities before mutations, and only replays a durably recorded exact failure", async () => {
    const created = await enqueue(jobRequest({ jobs: [canonicalJob], scan_generation: generation }));
    const job = (await created.json()).jobs[0].id;
    const queued = snapshot(current);
    for (const bad of [
      { github_run_id: null }, { github_run_id: true }, { github_run_id: [7] }, { github_run_id: " 7" },
      { github_run_id: "7e0" }, { github_run_id: "07" }, { github_run_id: "7\n" },
      { github_sha: build.toUpperCase() }, { github_sha: build + "\n" }, { runner_id: "" },
      { runner_id: ["fixture-runner"] }, { runner_id: "fixture-runner\n" },
      { job_id: [job] }, { job_id: job + "\n" }, { job_id: "" },
    ]) {
      expect((await claim(jobRequest({ ...claimInput(job), ...bad, scan_generation: generation }))).status).toBe(400);
      expect(snapshot(current)).toEqual(queued);
    }
    const claimed = await claim(jobRequest({ ...claimInput(job), github_run_id: "7", scan_generation: generation }));
    expect(claimed.status).toBe(200);
    const attempt = (await claimed.json()).scan_attempt;
    expect(attempt).toEqual(fixtureAttempt);
    const running = snapshot(current);
    for (const bad of [undefined, null, { ...attempt, extra: true }, { ...attempt, attempt_count: 0 }, { ...attempt, runner_id: "other" }, { ...attempt, github_run_id: 8 }, { ...attempt, scanner_build: "c".repeat(40) }]) {
      const rejected = await callback(signedCallback({ job_id: job, scan_generation: generation, scan_attempt: bad, error: "failure" }));
      expect(rejected.status).toBe(409);
      expect(snapshot(current)).toEqual(running);
    }
    const failure = { job_id: job, scan_generation: generation, scan_attempt: attempt, error: "original failure" };
    expect(await (await callback(signedCallback(failure))).json()).toEqual({ status: "failed" });
    const failed = snapshot(current);
    expect(await (await callback(signedCallback(failure))).json()).toEqual({ status: "failed" });
    expect((await callback(signedCallback({ ...failure, error: "changed failure" }))).status).toBe(409);
    expect(snapshot(current)).toEqual(failed);
  });

  it("does not convert an unavailable success into a terminal failure receipt", async () => {
    const created = await enqueue(jobRequest({ jobs: [canonicalJob], scan_generation: generation }));
    const job = (await created.json()).jobs[0].id;
    const claimed = await claim(jobRequest({ ...claimInput(job), scan_generation: generation }));
    const attempt = (await claimed.json()).scan_attempt;
    const bundle = validBundle();
    bundle.metadata.scanner_build = build.toUpperCase();
    const running = snapshot(current);
    const payload = { job_id: job, scan_generation: generation, scan_attempt: attempt, provider_request: providerRequest(), bundle };
    expect((await callback(signedCallback(payload))).status).toBe(503);
    expect(snapshot(current)).toEqual(running);
    expect((await callback(signedCallback(payload))).status).toBe(503);
    expect(snapshot(current)).toEqual(running);
  });

  it("keeps archive-only jobs and reports read-only with exact ACL; rejects an unknown callback as absent, not a fake failure acknowledgement", async () => {
    const before = snapshot(current);
    const absent = await callback(signedCallback({ job_id: previousJob, scan_generation: generation, scan_attempt: fixtureAttempt, error: "old job" }));
    expect(absent.status).toBe(404);
    expect(snapshot(current)).toEqual(before);
    const oldQueued = await claim(jobRequest({ ...claimInput("cccccccc-1111-4111-8111-cccccccccccc"), scan_generation: generation }));
    expect(oldQueued.status).toBe(204);
    expect(count(current,"app_scan_jobs")).toBe(0);
    for (const id of ["previous-scan", "legacy-scan"]) {
      const allowed = await exactRead(id, memberToken);
      expect(allowed.status).toBe(200);
      expect(await allowed.json()).toMatchObject({ scan: { id, artifact_sha256: artifactSha } });
      expect((await exactRead(id, otherToken)).status).toBe(404);
      expect((await exactRead(id)).status).toBe(404);
    }
    expect((await exactRead("missing", memberToken)).status).toBe(404);
    expect(previousHandle.batch).not.toHaveBeenCalled();
    expect(legacyHandle.batch).not.toHaveBeenCalled();
  });

  it("misconfiguration and aliasing stop before any Supabase or archive fallback, even for a signed current callback", async () => {
    const pristine = snapshot(current);
    const good = env;
    for (const bad of [
      { ...good, ABSCISSA_SCAN_GENERATION_ID: "" },
      { ...good, ABSCISSA_SCAN_GENERATION_ID: generation + "\n" },
      { ...good, MULTI_SCAN_ENABLED: "true" },
      { ...good, ABSCISSA_PREPARED_REPORT_OBJECT_WRITES: "1" },
      { ...good, ABSCISSA_REPORT_OBJECT_WRITES: "1" },
      { ...good, NEXT_PUBLIC_SITE_URL: "https://abscissa.dev" },
      { ...good, ABSCISSA_PREVIOUS_SCAN_DATA: undefined },
      { ...good, ABSCISSA_LEGACY_SCAN_DATA: currentHandle },
      { ...good, ABSCISSA_REGISTRY: currentHandle },
    ]) {
      env = bad;
      expect((await enqueue(jobRequest({ jobs: [canonicalJob], scan_generation: generation }))).status).toBe(503);
      expect((await claim(jobRequest({ ...claimInput(), scan_generation: generation }))).status).toBe(503);
      expect((await callback(signedCallback({ job_id: previousJob, scan_generation: generation, error: "failure" }))).status).toBe(503);
      expect((await publicIntake(jobRequest({ extension_id: extension }))).status).toBe(503);
      expect((await publicProgress(new Request(origin + "/api/deep-scans?extension_id=" + extension))).status).toBe(503);
      expect((await jobProgress(new Request(origin + "/api/deep-scans/job"), { params: Promise.resolve({ id: previousJob }) })).status).toBe(503);
      expect((await exactRead("previous-scan", memberToken)).status).toBe(503);
      expect(snapshot(current)).toEqual(pristine);
    }
    env = good;
    // Credentials/signature must be verified before the trusted generation.
    expect((await enqueue(jobRequest({ jobs: [canonicalJob], scan_generation: generation }, false))).status).toBe(401);
    expect((await claim(jobRequest({ ...claimInput(), scan_generation: generation }, false))).status).toBe(401);
    expect((await callback(signedCallback({ job_id: previousJob, scan_generation: generation, error: "bad" }, false))).status).toBe(401);
    const badOrigin = "https://abscissa.dev";
    expect((await enqueue(jobRequest({ jobs: [canonicalJob], scan_generation: generation }, true, badOrigin))).status).toBe(409);
    expect((await claim(jobRequest({ ...claimInput(), scan_generation: generation }, true, badOrigin))).status).toBe(409);
    expect((await callback(signedCallback({ job_id: previousJob, scan_generation: generation, error: "old" }, true, badOrigin))).status).toBe(409);
    for (const wrongGeneration of [undefined, previousGeneration, generation.toUpperCase()]) {
      expect((await enqueue(jobRequest({ jobs: [canonicalJob], scan_generation: wrongGeneration }))).status).toBe(409);
    }
    expect(snapshot(current)).toEqual(pristine);
    expect(previousHandle.prepare).not.toHaveBeenCalled();
    expect(legacyHandle.prepare).not.toHaveBeenCalled();
  });

  it("keeps public intake and legacy dispatch off while the scanner interoperability contract is missing", async () => {
    expect(await getDeepScanHealth()).toMatchObject({ accepting_requests: false, status: "configuration_unavailable" });
    const response = await publicIntake(jobRequest({ extension_id: extension, version: "1.0.0" }));
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: "configuration_unavailable" });
    expect(await dispatchCloudflareDeepScan(previousJob)).toBe(false);
    expect(count(current,"app_scan_jobs")).toBe(0);
    expect(count(current,"app_scan_job_events")).toBe(0);
  });

  it("preserves the disabled-mode D1 enqueue, claim and signed callback contract without a generation field", async () => {
    env.ABSCISSA_FRESH_SCAN_GENERATION = "0";
    delete env.ABSCISSA_SCAN_GENERATION_ID;
    delete env.ABSCISSA_PREVIOUS_SCAN_DATA;
    // Existing non-fresh D1 path, exactly the old contract.
    expect(privateDb()).toBe(currentHandle);
    const pristine = snapshot(current);
    for (const explicitGeneration of [generation, null, ""]) {
      expect((await enqueue(jobRequest({ jobs: [canonicalJob], scan_generation: explicitGeneration }))).status).toBe(409);
      expect((await claim(jobRequest({ ...claimInput(), scan_generation: explicitGeneration }))).status).toBe(409);
      expect((await callback(signedCallback({ job_id: previousJob, scan_generation: explicitGeneration, error: "wrong mode" }))).status).toBe(409);
      expect(snapshot(current)).toEqual(pristine);
    }
    const created = await enqueue(jobRequest({ jobs: [canonicalJob] }));
    expect(created.status).toBe(200);
    const result = await created.json();
    expect(result).not.toHaveProperty("scan_generation");
    const job = result.jobs[0].id;
    const response = await claim(jobRequest(claimInput(job)));
    expect(response.status).toBe(200);
    const legacyClaim = await response.json();
    expect(legacyClaim).not.toHaveProperty("scan_generation");
    expect(legacyClaim).not.toHaveProperty("scan_attempt");
    expect((await callback(signedCallback({ job_id: job, scan_attempt: fixtureAttempt, error: "wrong mode" }))).status).toBe(409);
    expect((await callback(signedCallback({ job_id: job, provider_request: providerRequest(), bundle: validBundle() }))).status).toBe(409);
    expect((await callback(signedCallback({ job_id: job, bundle: validBundle() }))).status).toBe(200);
    expect(count(current,"app_scan_reports")).toBe(1);
  });
});
