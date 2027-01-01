import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const nonScan = vi.hoisted(() => ({
  notifications: vi.fn(async () => undefined),
  posts: vi.fn(async () => undefined),
  health: vi.fn(async () => undefined),
  analytics: vi.fn(async () => undefined),
  badges: vi.fn(async () => undefined),
}));
vi.mock("./cloudflareNotificationQueue", () => ({ deliverCloudflareNotifications: nonScan.notifications }));
vi.mock("./admin/publishingWorker", () => ({ publishScheduledPosts: nonScan.posts }));
vi.mock("./admin/healthWorker", () => ({ evaluateAdminHealth: nonScan.health }));
vi.mock("./admin/retention", () => ({ cleanupAnalytics: nonScan.analytics }));
vi.mock("./cloudflareBadgeHealth", () => ({ reconcileCloudflareBadgeHealth: nonScan.badges }));

import { runCloudflareWorkerSchedule } from "./cloudflareWorkerSchedule";
import { dispatchQueuedCloudflareScan } from "./cloudflareScheduledScan";
import { dispatchAttempt } from "./multiScan/dispatch";
import { startBatchAdmission } from "./multiScan/coordinator";
import { recoverBatchScans } from "./multiScan/recovery";
import { testDatabase } from "./multiScan/testDatabase";

const now = new Date("2026-12-31T22:00:00.000Z");
const scanCron = { scheduledTime: now.getTime(), cron: "*/5 * * * *" };
const github = vi.fn<typeof fetch>();
const queuedJob = "candidate-550e8400-e29b-41d4-a716-446655440000";
function fixture() {
  const f = testDatabase();
  f.db.prepare("INSERT INTO app_scan_jobs(id,extension_id,version,created_at,updated_at) VALUES(?,?,?,?,?)")
    .run(queuedJob, "fixture.extension", "1", now.toISOString(), now.toISOString());
  return f;
}
function snapshot(f: ReturnType<typeof fixture>) {
  return {
    jobs: f.db.prepare("SELECT * FROM app_scan_jobs ORDER BY id").all(),
    events: f.db.prepare("SELECT * FROM app_scan_job_events ORDER BY id").all(),
    batches: f.db.prepare("SELECT * FROM app_scan_batches ORDER BY id").all(),
    attempts: f.db.prepare("SELECT * FROM app_scan_batch_attempts ORDER BY id").all(),
    slots: f.db.prepare("SELECT * FROM app_scan_batch_slots ORDER BY slot_id").all(),
  };
}
const asBinding = (f: ReturnType<typeof fixture>) => f.binding as unknown as D1Database;

describe("actual scheduled Worker scan-maintenance handler (offline)", () => {
  beforeEach(() => {
    github.mockReset();
    vi.stubGlobal("fetch", github);
    Object.values(nonScan).forEach(mock => mock.mockClear());
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

  it.each([true, false])("fresh mode quarantines every scheduled service even if current binding exists (%s)", async currentExists => {
    const current = fixture(), previous = fixture(), legacy = fixture(), registry = fixture();
    const fixtures = [current, previous, legacy, registry];
    const before = fixtures.map(snapshot);
    const access = fixtures.map(f => ({ prepare: vi.spyOn(f.binding, "prepare"), batch: vi.spyOn(f.binding, "batch") }));
    const env = {
      ABSCISSA_FRESH_SCAN_GENERATION: "1",
      ABSCISSA_SCAN_DATA: currentExists ? asBinding(current) : undefined,
      ABSCISSA_PREVIOUS_SCAN_DATA: asBinding(previous),
      ABSCISSA_LEGACY_SCAN_DATA: asBinding(legacy),
      ABSCISSA_REGISTRY: asBinding(registry),
      GITHUB_ACTIONS_TOKEN: "fixture-only",
      // This is an invalid fresh-mode combination. It must not run old recovery.
      MULTI_SCAN_ENABLED: "true",
      MONITORING_ENCRYPTION_KEY: "fixture-not-a-secret",
    };
    await runCloudflareWorkerSchedule(scanCron, env);
    for (const spy of access) {
      expect(spy.prepare).not.toHaveBeenCalled();
      expect(spy.batch).not.toHaveBeenCalled();
    }
    expect(fixtures.map(snapshot)).toEqual(before);
    expect(github).not.toHaveBeenCalled();

    // Non-scan services also have unverified physical ownership and routing.
    for (const mock of Object.values(nonScan)) expect(mock).not.toHaveBeenCalled();
  });

  it("fresh Worker quarantine returns before even reading a candidate binding", async () => {
    vi.stubEnv("ABSCISSA_FRESH_SCAN_GENERATION", "1");
    const env = {
      get ABSCISSA_SCAN_DATA(): D1Database { throw new Error("current binding must not be selected"); },
      get ABSCISSA_REGISTRY(): D1Database { throw new Error("registry fallback must not be selected"); },
    };
    await runCloudflareWorkerSchedule(scanCron, env);
    await runCloudflareWorkerSchedule({ ...scanCron, cron: "0 0 * * *" }, env);
    for (const mock of Object.values(nonScan)) expect(mock).not.toHaveBeenCalled();
    expect(github).not.toHaveBeenCalled();
  });

  it.each([undefined, "0"])("disabled legacy cron still reserves and dispatches one queued scan (%s)", async flag => {
    const current = fixture(), previous = fixture();
    const previousBefore = snapshot(previous);
    github.mockResolvedValue(new Response(null, { status: 204 }));
    const env = {
      ABSCISSA_FRESH_SCAN_GENERATION: flag,
      ABSCISSA_SCAN_DATA: asBinding(current),
      ABSCISSA_PREVIOUS_SCAN_DATA: asBinding(previous),
      GITHUB_ACTIONS_TOKEN: "fixture-only", MULTI_SCAN_ENABLED: "false", MONITORING_ENCRYPTION_KEY: "fixture-not-a-secret",
    };
    await runCloudflareWorkerSchedule(scanCron, env);
    expect(github).toHaveBeenCalledTimes(1);
    expect(String(github.mock.calls[0][0])).toContain("/actions/workflows/deep-scan.yml/dispatches");
    expect(JSON.parse(String(github.mock.calls[0][1]?.body))).toEqual({
      ref: "main", inputs: { job_id: queuedJob, worker_count: "1" }, return_run_details: true,
    });
    expect(snapshot(current).jobs[0]).toMatchObject({ status: "queued", lifecycle_stage: "dispatched", dispatch_count: 1 });
    expect(snapshot(previous)).toEqual(previousBefore);
    expect(nonScan.notifications).toHaveBeenCalledExactlyOnceWith(current.binding, undefined, undefined, "fixture-not-a-secret");
    expect(nonScan.posts).toHaveBeenCalledExactlyOnceWith(current.binding, env);
    expect(nonScan.health).toHaveBeenCalledExactlyOnceWith(current.binding, env);
    expect(nonScan.notifications.mock.invocationCallOrder[0]).toBeLessThan(nonScan.posts.mock.invocationCallOrder[0]);
    expect(nonScan.posts.mock.invocationCallOrder[0]).toBeLessThan(nonScan.health.mock.invocationCallOrder[0]);
    expect(nonScan.analytics).not.toHaveBeenCalled();
    expect(nonScan.badges).not.toHaveBeenCalled();
  });

  it("direct cron, batch admission, recovery and dispatch entrypoints also fail closed", async () => {
    const current = fixture();
    const before = snapshot(current);
    const prepare = vi.spyOn(current.binding, "prepare"), batch = vi.spyOn(current.binding, "batch");
    const env = { ABSCISSA_FRESH_SCAN_GENERATION: "1", MULTI_SCAN_ENABLED: "true", GITHUB_ACTIONS_TOKEN: "fixture-only" };
    expect(await dispatchQueuedCloudflareScan(env, current.binding, now)).toEqual({ dispatched: false, reason: "fresh_generation_unavailable" });
    expect(await startBatchAdmission(current.binding, env, now)).toEqual([]);
    await recoverBatchScans(current.binding, env, now);
    await dispatchAttempt(current.binding, env, "fixture-attempt", now);
    expect(prepare).not.toHaveBeenCalled();
    expect(batch).not.toHaveBeenCalled();
    expect(github).not.toHaveBeenCalled();
    expect(snapshot(current)).toEqual(before);
  });

  it("matches runtime flag precedence without an OpenNext request context", async () => {
    const current = fixture();
    vi.stubEnv("ABSCISSA_FRESH_SCAN_GENERATION", "1");
    const before = snapshot(current);
    const env = { GITHUB_ACTIONS_TOKEN: "fixture-only" };
    expect(await dispatchQueuedCloudflareScan(env, current.binding, now)).toEqual({ dispatched: false, reason: "fresh_generation_unavailable" });
    expect(await dispatchQueuedCloudflareScan({ ...env, ABSCISSA_FRESH_SCAN_GENERATION: "" }, current.binding, now)).toEqual({ dispatched: false, reason: "fresh_generation_unavailable" });
    expect(snapshot(current)).toEqual(before);
    expect(github).not.toHaveBeenCalled();
    github.mockResolvedValue(new Response(null, { status: 204 }));
    expect(await dispatchQueuedCloudflareScan({ ...env, ABSCISSA_FRESH_SCAN_GENERATION: "0" }, current.binding, now)).toMatchObject({ dispatched: true });
    expect(github).toHaveBeenCalledTimes(1);
  });

  it.each([undefined, "0"])("legacy non-scan daily maintenance stays unchanged (%s)", async flag => {
    const current = fixture(), previous = fixture();
    const before = [current, previous].map(snapshot);
    const env = { ABSCISSA_SCAN_DATA: asBinding(current), ABSCISSA_PREVIOUS_SCAN_DATA: asBinding(previous), ABSCISSA_FRESH_SCAN_GENERATION: flag, MONITORING_ENCRYPTION_KEY: "fixture-key" };
    await runCloudflareWorkerSchedule({ scheduledTime: now.getTime(), cron: "0 0 * * *" }, env);
    expect(nonScan.analytics).toHaveBeenCalledExactlyOnceWith(current.binding);
    expect(nonScan.badges).toHaveBeenCalledExactlyOnceWith(current.binding, undefined, "fixture-key");
    expect(nonScan.analytics.mock.invocationCallOrder[0]).toBeLessThan(nonScan.badges.mock.invocationCallOrder[0]);
    expect(nonScan.notifications).not.toHaveBeenCalled();
    expect(nonScan.posts).not.toHaveBeenCalled();
    expect(nonScan.health).not.toHaveBeenCalled();
    expect(github).not.toHaveBeenCalled();
    expect([current, previous].map(snapshot)).toEqual(before);
  });

  it.each([true, false])("fresh daily cron never selects or modifies a binding (%s)", async currentExists => {
    const current = fixture(), previous = fixture(), legacy = fixture(), registry = fixture();
    const fixtures = [current, previous, legacy, registry];
    const before = fixtures.map(snapshot);
    const access = fixtures.map(f => ({ prepare: vi.spyOn(f.binding, "prepare"), batch: vi.spyOn(f.binding, "batch") }));
    const env = {
      ABSCISSA_FRESH_SCAN_GENERATION: "1", ABSCISSA_SCAN_DATA: currentExists ? asBinding(current) : undefined,
      ABSCISSA_PREVIOUS_SCAN_DATA: asBinding(previous), ABSCISSA_LEGACY_SCAN_DATA: asBinding(legacy),
      ABSCISSA_REGISTRY: asBinding(registry), MONITORING_ENCRYPTION_KEY: "fixture-key",
    };
    await runCloudflareWorkerSchedule({ scheduledTime: now.getTime(), cron: "0 0 * * *" }, env);
    for (const mock of Object.values(nonScan)) expect(mock).not.toHaveBeenCalled();
    for (const spy of access) { expect(spy.prepare).not.toHaveBeenCalled(); expect(spy.batch).not.toHaveBeenCalled(); }
    expect(github).not.toHaveBeenCalled();
    expect(fixtures.map(snapshot)).toEqual(before);
  });
});
