import { setTimeout as sleep } from "node:timers/promises";

const ATTEMPTS = 3;
const AUTH_QUERY_TIMEOUT = "(EAUTHQUERY) auth_query secret check timed out";

// Only the exact observed pooler authentication-timeout pair is retryable.
// XX000 alone covers unrelated permanent server failures. Generic auth errors,
// password failures and unknown responses must not get a retry.
export function isCatalogInitialAuthTimeout(error) {
  return error !== null && typeof error === "object"
    && error.code === "XX000" && error.message === AUTH_QUERY_TIMEOUT;
}

// Only the initial read-only active release query, before any writes or
// marketplace fan-out. Each attempt constructs a fresh query (pg.Pool owns
// failed connection cleanup); never retry a mutation or whole refresh.
function failure(message, code) {
  // Preserve standard SQLSTATE and known connection classification only;
  // never attach provider message, detail, hint, credentials or raw cause.
  const error = new Error(message);
  if (typeof code === "string" && (/^[0-9A-Z]{5}$/.test(code) || ["ECONNRESET","ECONNREFUSED","ETIMEDOUT","ENOTFOUND"].includes(code))) error.code = code;
  return error;
}

export async function readInitialCatalogRelease(db) {
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    let result;
    try {
      result = await db.from("scan_publication_releases")
        .select("id,scanner_build,accuracy_gate_corpus_id,accuracy_gate_corpus_version,accuracy_gate_sha256")
        .eq("active", true).limit(1).maybeSingle();
    } catch (error) {
      result = {error};
    }
    if (result && result.error === null) return result;
    if (!isCatalogInitialAuthTimeout(result?.error)) {
      throw failure("Initial catalog database read failed; not retrying an unverified connection error.", result?.error?.code);
    }
    if (attempt === ATTEMPTS) {
      throw failure("Initial catalog database authentication timed out after 3 attempts; no catalog writes attempted.", "XX000");
    }
    console.warn(`Initial catalog database authentication timed out; retry ${attempt + 1} of ${ATTEMPTS}.`);
    await sleep(attempt * 1000);
  }
  throw new Error("Initial catalog database read unavailable.");
}
