import { fileURLToPath } from "node:url";

const MISSING_SCAN = "Scan failure rate is unavailable or invalid.";
const MISSING_NOTIFICATION = "Notification failure rate is unavailable or invalid.";
const RUNNER_DELAY_REASON = "Deep Scan runner is runner_delayed.";
const STALE_PUBLICATION_REASONS = new Set([
  "Active release is missing published reports.",
  "Public scan corpus is older than 30 hours.",
]);
const KNOWN_REASONS = new Set([
  ...STALE_PUBLICATION_REASONS,
  RUNNER_DELAY_REASON, MISSING_SCAN, MISSING_NOTIFICATION,
  "Deep Scan runner is configuration_unavailable.",
  "Deep Scan runner is storage_unavailable.",
  "No active public classification release.",
  "Active public classification release has no accuracy-gate attestation.",
  "Public release report counts are invalid.",
  "Public scan corpus timestamp is missing or invalid.",
  "Scan failure rate exceeds 10 percent.",
  "Notification failure rate exceeds 10 percent.",
  "Cloudflare D1 daily read quota exhausted. Publication health could not be verified.",
]);

function safeReasonSummary(body) {
  if (!Array.isArray(body?.reasons)) return "No valid health reasons returned.";
  const known = [...new Set(body.reasons.filter((reason) => KNOWN_REASONS.has(reason)))];
  if (body.reasons.some((reason) => !KNOWN_REASONS.has(reason))) known.push("Unrecognized health reason.");
  return known.join(" ") || "No health reasons returned.";
}

/**
 * Classify the protected release-health response for the catalog workflow.
 * A delayed GitHub runner is observable and still accepts queued requests, so
 * it should warn without making an otherwise successful catalog refresh fail.
 */
export function classifyReleaseHealth(status, body) {
  if (status >= 200 && status < 300 && body?.healthy === true && Array.isArray(body.reasons) && body.reasons.length === 0) {
    return { outcome: "pass", message: "Public release health passed." };
  }

  // Catalog refresh can legitimately run during an idle period. Preserve a
  // warning here while the protected launch check remains strictly unhealthy.
  const missingSamples = [
    ...(body?.scan_failure_rate === null ? [MISSING_SCAN] : []),
    ...(body?.notification_failure_rate === null ? [MISSING_NOTIFICATION] : []),
  ];
  const nonfatalReasons = [...missingSamples, RUNNER_DELAY_REASON, ...STALE_PUBLICATION_REASONS];
  if (status === 503 && body?.healthy === false && ["ready", "runner_delayed"].includes(body?.runner_status) &&
      Number(body?.current_report_count || 0) > 0 && missingSamples.length &&
      [null, 0].includes(body?.scan_failure_rate) && [null, 0].includes(body?.notification_failure_rate) &&
      Array.isArray(body?.reasons) && body.reasons.length > 0 &&
      missingSamples.every((reason) => body.reasons.includes(reason)) &&
      body.reasons.includes(RUNNER_DELAY_REASON) === (body.runner_status === "runner_delayed") &&
      body.reasons.every((reason) => nonfatalReasons.includes(reason))) {
    return { outcome: "warn", message: `Catalog refresh completed; scan or notification samples are unavailable. Launch health remains unverified. ${safeReasonSummary(body)}` };
  }

  if (
    status === 503 &&
    body?.healthy === false &&
    Array.isArray(body.reasons) &&
    body.reasons.length === 1 &&
    body.reasons[0] === RUNNER_DELAY_REASON
  ) {
    return {
      outcome: "warn",
      message: `${RUNNER_DELAY_REASON} Catalog refresh completed; queued scans remain accepted. Launch health remains unverified.`,
    };
  }

  // Catalog refresh and scan publication are separate pipelines. An older
  // immutable release can remain stale after later scans supersede members,
  // while the database, runner, and current scan pipeline are healthy. Keep
  // that condition visible as a warning without marking catalog refresh as a
  // failed deployment.
  if (
    status === 503 &&
    body?.healthy === false &&
    body?.runner_status === "ready" &&
    body?.scan_failure_rate === 0 &&
    body?.notification_failure_rate === 0 &&
    Number(body?.current_report_count || 0) > 0 &&
    Array.isArray(body.reasons) &&
    body.reasons.length > 0 &&
    body.reasons.every((reason) => STALE_PUBLICATION_REASONS.has(reason))
  ) {
    return {
      outcome: "warn",
      message: `Catalog refresh completed; the older publication manifest needs a future scan-corpus refresh. Launch health remains unverified. ${safeReasonSummary(body)}`,
    };
  }

  if (
    status === 503 &&
    body?.healthy === false &&
    body?.runner_status === "runner_delayed" &&
    body?.scan_failure_rate === 0 &&
    body?.notification_failure_rate === 0 &&
    Number(body?.current_report_count || 0) > 0 &&
    Array.isArray(body.reasons) &&
    body.reasons.length > 0 &&
    body.reasons.every((reason) => [RUNNER_DELAY_REASON, "Public scan corpus is older than 30 hours."].includes(reason))
  ) {
    return {
      outcome: "warn",
      message: `Catalog refresh completed; Cloudflare D1 has reports, while the GitHub scan runner heartbeat is delayed. Launch health remains unverified. ${safeReasonSummary(body)}`,
    };
  }

  return {
    outcome: "fail",
    message: `Public release health failed: ${status}. ${safeReasonSummary(body)}`,
  };
}

async function main() {
  const baseUrl = process.env.LAUNCH_HEALTH_URL || "https://abscissa.dev";
  const secret = process.env.LAUNCH_HEALTH_SECRET;
  if (!secret) throw new Error("LAUNCH_HEALTH_SECRET is required.");

  const headers = { "x-guardrails-health-token": secret };
  if (process.env.VERCEL_AUTOMATION_BYPASS_SECRET) {
    headers["x-vercel-protection-bypass"] = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  }

  let response;
  try {
    response = await fetch(`${baseUrl.replace(/\/$/, "")}/api/internal/launch-health`, {
      headers,
      signal: AbortSignal.timeout(30_000),
      redirect: "error",
    });
  } catch {
    throw new Error("Protected public release health request failed (network, timeout, or redirect).");
  }
  const body = await response.json().catch(() => null);
  const result = classifyReleaseHealth(response.status, body);

  if (result.outcome === "pass") {
    console.log(result.message);
    return;
  }
  if (result.outcome === "warn") {
    console.warn(`::warning::${result.message}`);
    return;
  }
  throw new Error(result.message);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
