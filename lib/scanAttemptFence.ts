import "server-only";

export type ScanAttempt = { attempt_count: number; runner_id: string; github_run_id: number; scanner_build: string };
export type FreshProviderRequest = { extension_id: string; version: string; registry: "vs-marketplace" | "openvsx"; target_platform: string };
export type FreshCallbackFence = { attempt: ScanAttempt; bodySha256: string; providerRequest?: FreshProviderRequest };
export function parseFreshProviderRequest(value: unknown): FreshProviderRequest | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const keys = ["extension_id", "version", "registry", "target_platform"];
  if (Object.keys(row).length !== keys.length || !keys.every(key => Object.hasOwn(row,key))) return null;
  const { extension_id, version, registry, target_platform } = row;
  if (typeof extension_id !== "string" || extension_id.length > 200 ||
    !/^[a-z0-9][a-z0-9_-]*\.[a-z0-9][a-z0-9_.-]*$/.test(extension_id) || /[^a-z0-9_.-]/.test(extension_id) ||
    typeof version !== "string" || !/^[A-Za-z0-9][A-Za-z0-9.+_-]{0,79}$/.test(version) || /[^A-Za-z0-9.+_-]/.test(version) ||
    (registry !== "vs-marketplace" && registry !== "openvsx") ||
    typeof target_platform !== "string" || !/^[a-z0-9][a-z0-9-]{0,31}$/.test(target_platform) || /[^a-z0-9-]/.test(target_platform) ||
    (registry === "openvsx" && target_platform !== "universal")) return null;
  return { extension_id, version, registry, target_platform };
}


export class FreshScanAttemptMismatchError extends Error {
  constructor() {
    super("The callback does not match the current scan attempt.");
    this.name = "FreshScanAttemptMismatchError";
  }
}

export class FreshScanAttemptStorageError extends Error {
  constructor(cause: unknown) {
    super("The scan attempt transaction is unavailable.", { cause });
    this.name = "FreshScanAttemptStorageError";
  }
}

export function parseScanAttempt(value: unknown): ScanAttempt | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (Object.keys(row).length !== 4 || !["attempt_count", "runner_id", "github_run_id", "scanner_build"].every(key => Object.hasOwn(row, key))) return null;
  const { attempt_count, runner_id, github_run_id, scanner_build } = row;
  if (typeof attempt_count !== "number" || !Number.isSafeInteger(attempt_count) || attempt_count <= 0 ||
      typeof github_run_id !== "number" || !Number.isSafeInteger(github_run_id) || github_run_id <= 0 ||
      typeof runner_id !== "string" || runner_id.length === 0 || runner_id.length > 120 || /[^a-zA-Z0-9._:-]/.test(runner_id) ||
      typeof scanner_build !== "string" || scanner_build.length !== 40 || /[^0-9a-f]/.test(scanner_build)) return null;
  return { attempt_count, runner_id, github_run_id, scanner_build };
}

export function scanAttemptFromJob(row: Record<string, unknown>): ScanAttempt | null {
  return parseScanAttempt({
    attempt_count: row.attempt_count,
    runner_id: row.runner_id,
    github_run_id: row.github_run_id,
    scanner_build: row.expected_scanner_build,
  });
}

export function sameScanAttempt(row: Record<string, unknown>, attempt: ScanAttempt): boolean {
  const current = scanAttemptFromJob(row);
  return current !== null && current.attempt_count === attempt.attempt_count &&
    current.runner_id === attempt.runner_id && current.github_run_id === attempt.github_run_id &&
    current.scanner_build === attempt.scanner_build;
}

export function attemptMismatchResponse() {
  return { error: "The callback does not match the current scan attempt or its durable receipt.", code: "scan_attempt_mismatch" };
}

// Used only in an atomic D1 write transaction; never a read-then-write guard.
export const runningAttemptPredicate =
  "id=? AND status='running' AND attempt_count=? AND runner_id=? AND github_run_id=? AND expected_scanner_build=? AND NOT EXISTS (SELECT 1 FROM app_scan_reports WHERE job_id=app_scan_jobs.id) AND EXISTS (SELECT 1 FROM app_fresh_scan_job_identity i WHERE i.job_id=app_scan_jobs.id AND i.extension_id=lower(app_scan_jobs.extension_id) AND i.version=app_scan_jobs.version AND i.target_platform=app_scan_jobs.target_platform AND i.scanner_build=app_scan_jobs.expected_scanner_build AND i.scan_purpose=app_scan_jobs.scan_purpose AND app_scan_jobs.requested_by IS NULL AND app_scan_jobs.profile='deep')";
export function attemptBindings(jobId: string, fence: FreshCallbackFence) {
  const a = fence.attempt;
  return [jobId, a.attempt_count, a.runner_id, a.github_run_id, a.scanner_build];
}

// Deterministic exact-body receipt. The digest is not an authentication token;
// the entire callback must already have passed signature and generation checks.
export function callbackReceipt(fence: FreshCallbackFence, scanId: string | null) {
  return JSON.stringify({ scan_id: scanId, scan_attempt: fence.attempt, callback_sha256: fence.bodySha256 });
}
