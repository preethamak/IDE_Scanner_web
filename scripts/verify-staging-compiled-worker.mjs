// Local compiled-bundle preflight. All bindings/credentials are synthetic;
// dispatchFetch is in-process, and redirects are never followed.
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";

const root = resolve(process.argv[2] || "");
if (!process.argv[2]) throw new Error("Supply the Wrangler dry-run bundle directory");
const modules = [{ type: "ESModule", path: resolve(root, "staging-worker.js") },
  ...readdirSync(root).filter(name => /\.(?:wasm|bin)$/.test(name)).map(name => ({
    type: name.endsWith(".wasm") ? "CompiledWasm" : "Data", path: resolve(root, name),
  }))];
const origin = "https://testui.abscissa.dev";
const client = "local-fixture-only";
const revision = "fixture-only";
const options = await convertV4MiniflareOptions({
  modules, modulesRoot: root, compatibilityDate: "2026-09-10",
  compatibilityFlags: ["nodejs_compat", "allow_importable_env", "global_fetch_strictly_public"],
  d1Databases: ["ABSCISSA_REGISTRY", "ABSCISSA_SCAN_DATA", "ABSCISSA_AGENT_DATA"],
  bindings: { ABSCISSA_ADMIN_USER_IDS: "github:1", STAGING_REVIEWER_GITHUB_IDS: "2",
    STAGING_REVISION: revision, NEXT_PUBLIC_SITE_URL: origin,
    GITHUB_OAUTH_CLIENT_ID: client, GITHUB_OAUTH_CLIENT_SECRET: "fixture-only-not-a-real-secret" },
});
const worker = new Miniflare(options);
function privacy(response) {
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal(response.headers.get("x-robots-tag"), "noindex, nofollow");
  assert.equal(response.headers.get("x-abscissa-revision"), revision);
}
const fetchLocal = path => worker.dispatchFetch(origin + path, { redirect: "manual" });
try {
  for (const [path, status] of [["/robots.txt", 200], ["/sitemap.xml", 404], ["/", 401], ["/favicon.ico", 401], ["/unknown-fixture.html", 401]]) {
    const response = await fetchLocal(path);
    assert.equal(response.status, status, path);
    privacy(response);
    if (path === "/robots.txt") assert.ok((await response.text()).includes("Disallow: /"));
    if (status === 401) assert.ok((await response.text()).includes("Private staging"));
  }
  const start = await fetchLocal("/api/auth/github?next=%2Fadmin");
  assert.ok([302, 303, 307].includes(start.status), `OAuth initiation returned HTTP ${start.status}`);
  privacy(start);
  const destination = new URL(start.headers.get("location") || "/", origin);
  assert.ok(destination.origin === "https://github.com" && destination.pathname === "/login/oauth/authorize", "OAuth destination mismatch");
  assert.ok(destination.searchParams.get("client_id") === client && destination.searchParams.get("redirect_uri") === origin + "/api/auth/callback/github", "OAuth client/callback mismatch");
  const cookies = start.headers.getSetCookie();
  const state = cookies.find(cookie => cookie.startsWith("gr_oauth_state="));
  const next = cookies.find(cookie => cookie.startsWith("gr_oauth_next="));
  assert.ok(state && next, "Missing OAuth state/return cookies");
  const stateValue = decodeURIComponent(state.split(";", 1)[0].slice("gr_oauth_state=".length));
  assert.ok(stateValue.length >= 24 && destination.searchParams.get("state") === stateValue, "OAuth state cookie/destination mismatch");
  assert.ok(decodeURIComponent(next.split(";", 1)[0].slice("gr_oauth_next=".length)) === "/admin", "OAuth exact return path lost");
  assert.ok([state, next].every(cookie => /;\s*HttpOnly(?:;|$)/i.test(cookie) && /;\s*Secure(?:;|$)/i.test(cookie) && /;\s*SameSite=Lax(?:;|$)/i.test(cookie)), "OAuth cookie protections missing");
  // Missing callback state returns before any provider fetch. Never follow the
  // redirect or submit a code in this preflight.
  const callback = await fetchLocal("/api/auth/callback/github");
  assert.ok([302, 303, 307].includes(callback.status), "Missing-state callback did not fail closed");
  privacy(callback);
  const failure = new URL(callback.headers.get("location") || "/", origin);
  assert.ok(failure.origin === origin && failure.pathname === "/account" && failure.searchParams.get("error") === "invalid_state", "Callback validation mismatch");
  console.log("Compiled private staging Worker: root/robots/sitemap, OAuth initiation, state/return cookie protections and invalid-state callback passed.");
} finally { await worker.dispose(); }
