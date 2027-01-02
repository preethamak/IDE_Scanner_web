import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { stagingConfig } from "./staging-config.mjs";
import { requireStaging } from "./require-staging.mjs";
import { verifyStaging } from "./verify-staging.mjs";

const settings = {
  STAGING_REGISTRY_ID: "11111111-1111-4111-8111-111111111111",
  STAGING_SCAN_DATA_ID: "22222222-2222-4222-8222-222222222222",
  STAGING_GITHUB_CLIENT_ID: "fixture",
  STAGING_ADMIN_USER_IDS: "github:100",
  GITHUB_SHA: "a".repeat(40),
};
const prod = ts.parseConfigFileTextToJson("wrangler.jsonc", readFileSync("wrangler.jsonc","utf8")).config;
afterEach(() => vi.unstubAllEnvs());

describe("testui deployment", () => {
  it("keeps production owners in Cloudflare and staging owners in the test environment", () => {
    expect(prod.keep_vars).toBe(true);
    expect(prod.vars).not.toHaveProperty("ABSCISSA_ADMIN_USER_IDS");
    const stage = stagingConfig(settings);
    expect(stage.keep_vars).toBeUndefined();
    expect(stage.vars.ABSCISSA_ADMIN_USER_IDS).toBe(settings.STAGING_ADMIN_USER_IDS);
    expect(stage.vars.STAGING_REVIEWER_GITHUB_IDS).toBe("");
    expect(prod.vars).not.toHaveProperty("STAGING_REVIEWER_GITHUB_IDS");
  });
  it("isolates the staging website and admin data", () => {
    const config = stagingConfig(settings);
    expect(config.vars.NEXT_PUBLIC_SITE_URL).toBe("https://testui.abscissa.dev");
    expect(config.routes).toBeUndefined();
    expect(config.route).toBeUndefined();
    expect(config.workers_dev).toBe(false);
    expect(config.preview_urls).toBe(false);
    expect(config.services).toEqual([{ binding: "WORKER_SELF_REFERENCE", service: config.name }]);
    expect(config.name).not.toBe(prod.name);
    expect(config.triggers).toBeUndefined();
    expect(config.send_email).toBeUndefined();
    expect(config.vars.NEXT_PUBLIC_SUPABASE_URL).toBeUndefined();
    expect(config.d1_databases.slice(0, 2).map(db => db.database_id)).toEqual([settings.STAGING_REGISTRY_ID, settings.STAGING_SCAN_DATA_ID]);
    const agentDb = config.d1_databases.find(db => db.binding === "ABSCISSA_AGENT_DATA");
    expect(agentDb).toMatchObject({ database_name: "abscissa-agent-staging", migrations_dir: "d1/migrations-agent" });
    expect(config.d1_databases).toHaveLength(3);
    expect(config.vars).not.toHaveProperty("AGENT_ENABLED");
    expect(() => stagingConfig({ ...settings, STAGING_SCAN_DATA_ID: agentDb.database_id })).toThrow("Separate staging");
  });
  it("deploys only the named staging Worker without database or routing credentials", () => {
    const workflow = readFileSync(".github/workflows/staging.yml", "utf8");
    expect(stagingConfig(settings).name).toBe("abscissa-web-staging");
    expect(workflow).not.toMatch(/wrangler (d1|triggers|domains|routes)\b/);
    expect(workflow).toContain("wrangler deploy --config wrangler.staging.json --secrets-file");
    expect(workflow.match(/secrets\.[A-Z_]+/g)?.sort()).toEqual([
      "secrets.STAGING_CLOUDFLARE_API_TOKEN", "secrets.STAGING_GITHUB_CLIENT_SECRET",
    ]);
  });
  it("rejects missing, shared or live resources", () => {
    for (const id of ["",settings.STAGING_SCAN_DATA_ID,...prod.d1_databases.map(d=>d.database_id)]) {
      expect(() => stagingConfig({...settings, STAGING_REGISTRY_ID:id})).toThrow();
    }
    expect(() => stagingConfig({...settings,STAGING_GITHUB_CLIENT_ID:prod.vars.GITHUB_OAUTH_CLIENT_ID})).toThrow();
  });
  it("checks staging before both production workflows", () => {
    for (const file of ["cloudflare-deploy", "cloudflare-code-deploy"]) {
      const workflow = readFileSync(".github/workflows/" + file + ".yml", "utf8");
      expect(workflow).toContain("github.ref == 'refs/heads/main'");
      expect(workflow).toContain("environment: production");
      expect(workflow).toContain("node scripts/require-staging.mjs");
      expect(workflow.indexOf("node scripts/require-staging.mjs")).toBeLessThan(workflow.indexOf("CLOUDFLARE_API_TOKEN"));
    }
  });
  const mainSha = "a".repeat(40), stageSha = "b".repeat(40), treeSha = "c".repeat(40);
  const oldSha = "d".repeat(40), driftTree = "e".repeat(40);
  const runId = 53012345678;
  const latestEndpoint = "actions/workflows/staging.yml/runs?branch=staging&per_page=1";
  const successfulRun = { id: runId, head_branch: "staging", head_sha: stageSha, status: "completed", conclusion: "success" };
  function gateFixture(overrides = {}) {
    vi.stubEnv("GITHUB_REF", "refs/heads/main");
    vi.stubEnv("GITHUB_SHA", mainSha);
    const values = {
      "commits/main": { sha: mainSha, commit: { tree: { sha: treeSha } } },
      "commits/staging": { sha: stageSha, commit: { tree: { sha: treeSha } } },
      [latestEndpoint]: { workflow_runs: [successfulRun] },
      ...overrides,
    };
    return vi.fn((endpoint) => values[endpoint]);
  }
  it("accepts only the exact current main and successful latest staging run for an identical full tree", () => {
    const api = gateFixture();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      expect(() => requireStaging(api)).not.toThrow();
      expect(api.mock.calls.map(([endpoint]) => endpoint)).toEqual(["commits/staging", "commits/main", latestEndpoint]);
      expect(log).toHaveBeenCalledWith(`Verified staging run ${runId} for tree ${treeSha}; main ${mainSha}; staging ${stageSha}`);
    } finally {
      log.mockRestore();
    }
  });
  it("reports the full-tree mismatch and exact revisions without checking or bypassing staging workflow evidence", () => {
    const api = gateFixture({ "commits/staging": { sha: stageSha, commit: { tree: { sha: driftTree } } } });
    expect(() => requireStaging(api)).toThrow(
      `The contents of main differ from staging. Test the final changes on staging first. trigger ${mainSha}; main ${mainSha} tree ${treeSha}; staging ${stageSha} tree ${driftTree}. Reconcile the full tracked tree into staging`,
    );
    expect(api).not.toHaveBeenCalledWith(latestEndpoint);
  });
  it("rejects a stale workflow SHA or any non-main ref before evaluating the deployment run", () => {
    const stale = gateFixture();
    vi.stubEnv("GITHUB_SHA", oldSha);
    expect(() => requireStaging(stale)).toThrow(`Only the current main commit may deploy. trigger ${oldSha}; main ${mainSha}`);
    expect(stale).not.toHaveBeenCalledWith(latestEndpoint);
    const wrong = gateFixture();
    vi.stubEnv("GITHUB_REF", "refs/heads/staging");
    expect(() => requireStaging(wrong)).toThrow("Only the current main commit may deploy.");
    expect(wrong).not.toHaveBeenCalledWith(latestEndpoint);
  });
  it.each([
    { head_sha: oldSha }, { head_branch: "main" }, { conclusion: "failure" }, { status: "in_progress" },
    { id: null }, { id: "invalid-run-id" },
  ])("rejects incomplete, wrong or malformed latest run evidence %j", patch => {
    const api = gateFixture({ [latestEndpoint]: { workflow_runs: [{ ...successfulRun, ...patch }] } });
    expect(() => requireStaging(api)).toThrow("The latest staging deployment must pass before production.");
    expect(api.mock.calls.filter(([endpoint]) => endpoint === latestEndpoint)).toHaveLength(1);
  });
  it("never selects an older successful run from an unexpected list", () => {
    for (const payload of [
      undefined, {}, { workflow_runs: null }, { workflow_runs: [] }, { workflow_runs: [null] },
      { workflow_runs: [{ ...successfulRun, status: "in_progress", conclusion: null }, successfulRun] },
    ]) {
      const api = gateFixture({ [latestEndpoint]: payload });
      expect(() => requireStaging(api)).toThrow("latest run evidence unavailable");
      expect(api.mock.calls.filter(([endpoint]) => endpoint === latestEndpoint)).toHaveLength(1);
    }
  });
  it("reports latest staging status as safe evidence and the operator's exact action", () => {
    const api = gateFixture({ [latestEndpoint]: { workflow_runs: [{ ...successfulRun, head_sha: oldSha, status: "in_progress", conclusion: null }] } });
    expect(() => requireStaging(api)).toThrow(`latest run ${runId}; head ${oldSha}; staging branch yes; completed no; successful no. Inspect the latest staging workflow for the exact staging revision`);
  });
  it("fails closed on malformed commit evidence without logging raw strings or throwing a shape TypeError", () => {
    const raw = String.fromCharCode(10) + "::error::private-token-fixture";
    for (const invalid of [null, {}, { sha: raw }, { sha: stageSha, commit: { tree: { sha: raw } } }]) {
      const api = gateFixture({ "commits/staging": invalid });
      let message = "";
      try { requireStaging(api); } catch (error) { message = error.message; }
      expect(message).toContain("The contents of main differ from staging.");
      expect(message).toContain("unavailable");
      expect(message).not.toContain(raw);
      expect(message).not.toContain("private-token-fixture");
    }
    const invalidMain = gateFixture({ "commits/main": { sha: raw, commit: { tree: { sha: raw } } } });
    expect(() => requireStaging(invalidMain)).toThrow("Only the current main commit may deploy.");
    expect(invalidMain).not.toHaveBeenCalledWith(latestEndpoint);
  });
  it("rejects an otherwise valid SHA with a terminal newline, even if API and trigger agree", () => {
    const suffixed = mainSha + String.fromCharCode(10);
    const coincident = gateFixture({ "commits/main": { sha: suffixed, commit: { tree: { sha: treeSha } } } });
    vi.stubEnv("GITHUB_SHA", suffixed);
    expect(() => requireStaging(coincident)).toThrow("trigger unavailable; main unavailable");
    const badTree = gateFixture({
      "commits/main": { sha: mainSha, commit: { tree: { sha: treeSha + String.fromCharCode(10) } } },
      "commits/staging": { sha: stageSha, commit: { tree: { sha: treeSha + String.fromCharCode(10) } } },
    });
    expect(() => requireStaging(badTree)).toThrow("The contents of main differ from staging.");
    const badRun = gateFixture({ [latestEndpoint]: { workflow_runs: [{ ...successfulRun, head_sha: stageSha + String.fromCharCode(10) }] } });
    expect(() => requireStaging(badRun)).toThrow("head unavailable");
  });
  it("does not interpolate untrusted run IDs, branch names, statuses or API error bodies", () => {
    const raw = String.fromCharCode(10) + "::error::private-token-fixture";
    const api = gateFixture({ [latestEndpoint]: { workflow_runs: [{ id: raw, head_sha: raw, head_branch: raw, status: raw, conclusion: raw }] } });
    let message = "";
    try { requireStaging(api); } catch (error) { message = error.message; }
    expect(message).toContain("latest run unavailable; head unavailable; staging branch no; completed no; successful no");
    expect(message).not.toContain("private-token-fixture");
    const failure = gateFixture();
    failure.mockImplementation(() => { throw new Error(raw); });
    try { requireStaging(failure); } catch (error) { message = error.message; }
    expect(message).toContain("Cannot verify staging commit from GitHub.");
    expect(message).not.toContain("private-token-fixture");
    const latestFailure = gateFixture();
    latestFailure.mockImplementation((endpoint) => {
      if (endpoint === latestEndpoint) throw new Error(raw);
      return endpoint === "commits/main" ? { sha: mainSha, commit: { tree: { sha: treeSha } } } : { sha: stageSha, commit: { tree: { sha: treeSha } } };
    });
    try { requireStaging(latestFailure); } catch (error) { message = error.message; }
    expect(message).toContain("Cannot verify latest staging deployment from GitHub.");
    expect(message).not.toContain("private-token-fixture");
  });
  it("protects all static assets and requires one GitHub owner", () => {
    expect(stagingConfig(settings).assets).toMatchObject({ run_worker_first: true, html_handling: "none", not_found_handling: "none" });
    for (const id of ["github:100,github:200", "google:100", "github:me", ""]) {
      expect(() => stagingConfig({...settings, STAGING_ADMIN_USER_IDS:id})).toThrow();
    }
  });
  it("waits only for an older, private staging revision and bounds the wait", async () => {
    const old = (status = 401, robots = "noindex") => new Response("Private staging", {
      status, headers: {"X-Abscissa-Revision":"b".repeat(40), "X-Robots-Tag":robots, "Cache-Control":"private, no-store"},
    });
    const wait = vi.fn(async () => {});
    await expect(verifyStaging(settings, async () => old(200), wait)).rejects.toThrow("Missing staging sign-in");
    await expect(verifyStaging(settings, async () => old(401, "index"), wait)).rejects.toThrow("privacy headers");
    expect(wait).not.toHaveBeenCalled();
    await expect(verifyStaging(settings, async () => old(), wait)).rejects.toThrow("Wrong staging revision");
    expect(wait).toHaveBeenCalledTimes(12);
  });
  it("keeps agent sign-in and account routes inside the staging gate", async () => {
    const protectedPaths = ["/auth/agent/status", "/auth/agent/start", "/auth/agent/callback", "/workspace"];
    for (const exposed of protectedPaths) {
      await expect(verifyStaging(settings, async url => new Response("Private staging", {
        status: new URL(url).pathname === exposed ? 200 : 401,
        headers: { "X-Abscissa-Revision": settings.GITHUB_SHA, "X-Robots-Tag": "noindex", "Cache-Control": "private, no-store" },
      }))).rejects.toThrow("Missing staging sign-in at " + exposed);
    }
  });
  it("checks the signed-out gate and the staging-only callback", async () => {
    const check = (callback,guest=401,stalePath=null) => verifyStaging(settings,async(url,options)=>{
      expect(options.redirect).toBe("manual");
      const headers = {"X-Robots-Tag":"noindex","X-Abscissa-Revision":settings.GITHUB_SHA,"Cache-Control":"private, no-store"};
      const path = new URL(url).pathname;
      if (path === stalePath) {
        headers["X-Abscissa-Revision"] = "b".repeat(40);
        stalePath = null;
      }
      if (path==="/api/auth/github") return new Response(null,{status:307,headers:{...headers,Location:"https://github.com/login/oauth/authorize?client_id=fixture&redirect_uri="+encodeURIComponent(callback)}});
      if (path==="/sitemap.xml") return new Response(null,{status:404,headers});
      if (path==="/robots.txt") return new Response("User-agent: *\nAllow: /\n\nUser-agent: Googlebot\nUser-agent: Bingbot\nDisallow: /\n\nUser-agent: *\nDisallow: /",{headers});
      return new Response("Private staging",{status:guest,headers});
    },async () => {});
    const callback="https://testui.abscissa.dev/api/auth/callback/github";
    await expect(check(callback)).resolves.toBeUndefined();
    for (const path of ["/", "/robots.txt", "/sitemap.xml", "/api/auth/github"]) {
      await expect(check(callback, 401, path)).resolves.toBeUndefined();
    }
    await expect(check(callback.replace("testui.",""), 401, "/api/auth/github")).rejects.toThrow("Incorrect staging");
    await expect(check(callback.replace("testui.",""))).rejects.toThrow();
    await expect(check(callback,200)).rejects.toThrow();
  });
});

it("configures reviewer subjects separately, never app-admin privileges; malformed config fails closed", () => {
  const config = stagingConfig({ ...settings, STAGING_REVIEWER_GITHUB_IDS: "200, 300,200" });
  expect(config.vars.ABSCISSA_ADMIN_USER_IDS).toBe("github:100");
  expect(config.vars.STAGING_REVIEWER_GITHUB_IDS).toBe("200,300");
  expect(stagingConfig({ ...settings, STAGING_REVIEWER_GITHUB_IDS: "" }).vars.STAGING_REVIEWER_GITHUB_IDS).toBe("");
  for (const malformed of ["200,", "200,username", "github:200", "001", "0", Array.from({length:21},(_,i)=>String(i+200)).join(",")]) {
    expect(() => stagingConfig({ ...settings, STAGING_REVIEWER_GITHUB_IDS: malformed })).toThrow();
  }
});
