const SHA = /^[0-9a-f]{40}$/i;
const MAX_ATTEMPTS = 3;
const MAX_WAIT_MS = 60_000;
const TRANSIENT = new Set([408, 500, 502, 503, 504]);

function exactBuild(value) {
  if (typeof value !== "string" || !SHA.test(value)) throw new Error("Canonical scanner build identity is invalid.");
  return value.toLowerCase();
}

// Respect server timing without retrying an ordinary access denial. Do not
// retry before an advertised rate-limit reset or retry-after time.
function retryDelay(response, attempt, now) {
  const retryAfter = response.headers.get("retry-after");
  const exhausted = response.headers.get("x-ratelimit-remaining") === "0";
  const rateLimited = response.status === 429 || (response.status === 403 && (retryAfter !== null || exhausted));
  if (!rateLimited && !TRANSIENT.has(response.status)) return null;
  let delay = rateLimited ? 60_000 : 1_000 * 2 ** attempt;
  if (retryAfter !== null) {
    const ms = /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1_000 : Date.parse(retryAfter) - now;
    if (!Number.isFinite(ms)) return null;
    delay = Math.max(1_000, ms);
  }
  if (rateLimited && exhausted) {
    const reset = response.headers.get("x-ratelimit-reset");
    if (!reset || !/^\d+$/.test(reset)) return null;
    const resetDelay = Number(reset) * 1_000 - now + 1_000;
    if (!Number.isFinite(resetDelay)) return null;
    delay = Math.max(retryAfter !== null ? delay : 1_000, resetDelay);
  }
  return delay;
}

export async function resolveCatalogScannerBuild({
  explicitBuild,
  repository = "preethamak/IDE_Scanner",
  fetchImpl = fetch,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = Date.now,
} = {}) {
  // This is the existing explicit-build option, not an inferred fallback.
  if (explicitBuild) return exactBuild(explicitBuild);
  let remainingWait = MAX_WAIT_MS;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    let response;
    try {
      response = await fetchImpl(`https://api.github.com/repos/${repository}/commits/main`, {
        headers: { Accept: "application/vnd.github+json", "User-Agent": "ide-scanner-catalog-refresh" },
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      if (attempt === MAX_ATTEMPTS - 1) throw new Error("Could not resolve the canonical scanner build (network error or timeout).");
      const delay = 1_000 * 2 ** attempt;
      if (delay > remainingWait) throw new Error("Canonical scanner build resolution exceeded its retry budget.");
      remainingWait -= delay;
      await sleep(delay);
      continue;
    }
    if (response.ok) return exactBuild((await response.json())?.sha);
    const delay = retryDelay(response, attempt, now());
    if (delay === null || delay > remainingWait || attempt === MAX_ATTEMPTS - 1) {
      const category = response.status === 403 && delay === null && response.headers.get("retry-after") === null && response.headers.get("x-ratelimit-remaining") !== "0"
        ? "access denied or unclassified 403" : "no usable response within the bounded retry policy";
      throw new Error(`Could not resolve the canonical scanner build (${response.status}); ${category}.`);
    }
    remainingWait -= delay;
    await sleep(delay);
  }
  throw new Error("Could not resolve the canonical scanner build.");
}
