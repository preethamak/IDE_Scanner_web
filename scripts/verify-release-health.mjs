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
 * Classify protected release health for the catalog workflow. A warning
 * preserves catalog success without claiming launch verification or queue
 * admission. Every warning shares the same closed set of consistent fields.
 */
export function classifyReleaseHealth(status, body) {
  if (status >= 200 && status < 300 && body?.healthy === true && Array.isArray(body.reasons) && body.reasons.length === 0) {
    return { outcome: "pass", message: "Public release health passed." };
  }

  const failure = { outcome: "fail", message: `Public release health failed: ${status}. ${safeReasonSummary(body)}` };
  if (
    status !== 503 || body?.healthy !== false ||
    !["ready", "runner_delayed"].includes(body?.runner_status) ||
    !Number.isSafeInteger(body?.current_report_count) || body.current_report_count <= 0 ||
    !Array.isArray(body.reasons) || !body.reasons.length
  ) return failure;

  // Match evaluatePublicationHealth: a sampled failure rate of at most 10%
  // is nonfatal; null means unavailable, not zero. Missing samples and delayed
  // runner reasons must correspond exactly to the respective fields.
  const validRate = (rate) => typeof rate === "number" && Number.isFinite(rate) && rate >= 0 && rate <= 0.1;
  const samples = [[body.scan_failure_rate, MISSING_SCAN], [body.notification_failure_rate, MISSING_NOTIFICATION]];
  if (!samples.every(([rate, reason]) => rate === null ? body.reasons.includes(reason) : validRate(rate) && !body.reasons.includes(reason))) return failure;

  const delayed = body.runner_status === "runner_delayed";
  if (body.reasons.includes(RUNNER_DELAY_REASON) !== delayed) return failure;

  const missingSamples = samples.filter(([rate]) => rate === null).map(([, reason]) => reason);
  const nonfatalReasons = [
    ...missingSamples, ...(delayed ? [RUNNER_DELAY_REASON] : []), ...STALE_PUBLICATION_REASONS,
  ];
  if (!body.reasons.every((reason) => nonfatalReasons.includes(reason))) return failure;

  const warn = (message) => ({
    outcome: "warn",
    message: `Catalog refresh completed; ${message} Launch health remains unverified. ${safeReasonSummary(body)}`,
  });
  if (missingSamples.length) return warn("scan or notification samples are unavailable.");

  if (delayed && body.reasons.length === 1) return warn("the GitHub scan runner heartbeat is delayed.");

  if (!delayed) return warn("the older publication manifest needs a future scan-corpus refresh.");

  if (body.reasons.every((reason) => [RUNNER_DELAY_REASON, "Public scan corpus is older than 30 hours."].includes(reason))) {
    return warn("published reports exist, while the GitHub scan runner heartbeat is delayed.");
  }

  return failure;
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
