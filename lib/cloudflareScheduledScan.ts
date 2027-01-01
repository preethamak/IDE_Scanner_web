import { freshScanDispatchBlocked } from "./freshScanDispatchGuard";
import type { PrivateDatabase } from "@/lib/cloudflarePrivate";
import { dispatchGithubDeepScan } from "@/lib/cloudflareGithubDispatch";
import { classifyD1ScanQueueError } from "./d1ScanQueueError";
import { recoverBatchScans } from "./multiScan/recovery";

type Row = Record<string, unknown>;
type SchedulerEnvironment = Record<string, unknown>;

export type ScheduledScanResult = {
  dispatched: boolean;
  job_id?: string;
  reason: "idle" | "recently_dispatched" | "dispatched" | "not_configured" | "github_unavailable" | "fresh_generation_unavailable";
};

/**
 * Cloudflare Cron backstop for GitHub's best-effort scheduled workflows.
 * Only queued work is dispatched; an idle system does not create runners.
 */
export async function dispatchQueuedCloudflareScan(
  env: SchedulerEnvironment,
  db: PrivateDatabase,
  now = new Date(),
): Promise<ScheduledScanResult> {
  // Cron bypasses Next runtime context. Never reserve work for the old
  // pinned scanner when a fresh generation is requested, even if invalid.
  if (freshScanDispatchBlocked(env)) return { dispatched: false, reason: "fresh_generation_unavailable" };
  const token = stringValue(env.GITHUB_ACTIONS_TOKEN);
  if (!token) return { dispatched: false, reason: "not_configured" };

  // Batch-created work has its own dispatch reservation and retry deadline.
  // A single scan shared by a batch remains eligible for ordinary recovery.
  const excludeBatch = env.MULTI_SCAN_ENABLED === "true"
    ? "AND NOT EXISTS (SELECT 1 FROM app_scan_batch_attempts a WHERE a.scan_job_id=j.id AND a.creates_job=1)"
    : "";
  const job = await db
    .prepare(`SELECT id,dispatch_count,updated_at FROM app_scan_jobs j WHERE status='queued' ${excludeBatch} ORDER BY created_at LIMIT 1`)
    .first<Row>();
  if (!job?.id) return { dispatched: false, reason: "idle" };

  const updatedAt = Date.parse(String(job.updated_at || ""));
  if (Number(job.dispatch_count || 0) > 0 && Number.isFinite(updatedAt) && now.getTime() - updatedAt < 10 * 60_000) {
    return { dispatched: false, job_id: String(job.id), reason: "recently_dispatched" };
  }

  // Reserve the job before calling GitHub. If D1 is unavailable (for example
  // after the free-tier row-read budget is exhausted), this write fails and we
  // do not launch another doomed matrix of workers every five minutes. The
  // optimistic predicates also prevent two cron invocations from dispatching
  // the same queued job concurrently.
  const timestamp = now.toISOString();
  const reservation = await db
    .prepare(
      `UPDATE app_scan_jobs
       SET dispatch_count=dispatch_count+1,lifecycle_stage='dispatching',updated_at=?,last_event_at=?
       WHERE id=? AND status='queued' AND dispatch_count=? AND updated_at=?`,
    )
    .bind(timestamp, timestamp, String(job.id), Number(job.dispatch_count || 0), String(job.updated_at || ""))
    .run();
  const changes = Number((reservation as { meta?: { changes?: unknown } } | null)?.meta?.changes);
  if (Number.isFinite(changes) && changes < 1) {
    return { dispatched: false, job_id: String(job.id), reason: "recently_dispatched" };
  }

  const owner = stringValue(env.GITHUB_REPO_OWNER) || "preethamak";
  const repository = stringValue(env.GITHUB_SCANNER_REPO) || "IDE_Scanner";
  const response = await dispatchGithubDeepScan({ token, owner, repository }, String(job.id));
  if (response.status === 401 || response.status === 403) {
    return { dispatched: false, job_id: String(job.id), reason: "github_unavailable" };
  }
  if (!response.ok) throw new Error(`Scheduled Deep Scan dispatch failed (${response.status}).`);

  await db
    .prepare("UPDATE app_scan_jobs SET lifecycle_stage='dispatched',updated_at=?,last_event_at=? WHERE id=? AND status='queued'")
    .bind(timestamp, timestamp, String(job.id))
    .run();
  return { dispatched: true, job_id: String(job.id), reason: "dispatched" };
}

/** Actual Cloudflare five-minute scan-maintenance entry point. The fresh
 * protocol has no approved dispatch/lease recovery counterpart yet. Keep both
 * paths off before touching even an accidentally supplied fallback binding. */
export async function runScheduledScanMaintenance(
  env: SchedulerEnvironment,
  db: PrivateDatabase,
  scheduledTime: Date,
): Promise<void> {
  if (freshScanDispatchBlocked(env)) return;
  if (env.MULTI_SCAN_ENABLED === "true") {
    try {
      await recoverBatchScans(db, env, scheduledTime);
    } catch {
      console.error("[scheduled-multi-scan] recovery failed");
    }
  }
  try {
    await dispatchQueuedCloudflareScan(env, db);
  } catch (error) {
    console.error("[scheduled-deep-scan] dispatch failed: " + classifyD1ScanQueueError(error));
  }
}

function stringValue(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}
