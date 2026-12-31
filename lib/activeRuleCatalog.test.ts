import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  available: vi.fn(),
  privateDb: vi.fn(),
  serviceDb: vi.fn(),
  hydrate: vi.fn(),
}));
vi.mock("@/lib/cloudflareDeepScan", () => ({ cloudflarePrivateAvailable: mocks.available, loadCloudflareReportJson: mocks.hydrate }));
vi.mock("@/lib/cloudflarePrivate", () => ({ privateDb: mocks.privateDb }));
vi.mock("@/lib/supabase", () => ({ serviceDb: mocks.serviceDb }));
vi.mock("@/lib/deepScanHealth", () => ({ getDeepScanHealth: vi.fn() }));
vi.mock("@/lib/cloudflareRegistry", () => ({ getCloudflareRegistrySection: vi.fn() }));

import { GET } from "@/app/api/rules/route";

type Row = Record<string, unknown>;
type SQLite = {
  exec(sql: string): void;
  close(): void;
  prepare(sql: string): { get(...args: unknown[]): Row | undefined; all(...args: unknown[]): Row[]; run(...args: unknown[]): unknown };
};
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: new (path: string) => SQLite };
const migration = (name: string) => readFileSync(new URL("../d1/migrations/" + name, import.meta.url), "utf8");
const stamp = "2026-12-31T00:00:00.000Z";
const digest = "a".repeat(64);
const releaseGate = {
  accuracy_gate_corpus_id: "synthetic-corpus",
  accuracy_gate_corpus_version: "1",
  accuracy_gate_sha256: "b".repeat(64),
};
const build = "c".repeat(40);
let sqlite: SQLite;
let queries: Array<{ sql: string; values: unknown[]; kind: "first" | "all" }>;
let transformPage: (rows: Row[], index: number) => Row[];
let transformFirst: (row: Row | null, sql: string) => Row | null;
let malformedFirst: boolean;
let pageIndex: number;
let pageSuccess: boolean | undefined;
type Statement = {
  bind: (...args: unknown[]) => Statement;
  first: () => Promise<Row | null>;
  all: () => Promise<{ success?: boolean; results: Row[] }>;
};
let adapter: { prepare: (sql: string) => Statement };

function statement(sql: string, values: unknown[] = []): Statement {
  return {
    bind: (...args) => statement(sql, args),
    first: async () => {
      queries.push({ sql, values, kind: "first" });
      if (malformedFirst) return undefined as unknown as null;
      return transformFirst(sqlite.prepare(sql).get(...values) ?? null, sql);
    },
    all: async () => {
      queries.push({ sql, values, kind: "all" });
      return { ...(pageSuccess === undefined ? {} : { success: pageSuccess }), results: transformPage(sqlite.prepare(sql).all(...values), pageIndex++) };
    },
  };
}

function bundle(extensionId: string, version = "1.0.0", otherDetail: Row = {}, ruleTitle = "Rule one") {
  return {
    metadata: {
      profile: "deep",
      intelligence_snapshot: { dynamic_sandbox: {
        status: "executed", execution: "controlled-bubblewrap", runtime_policy: "capability-gated-v1",
        executed: true, external_syscall_trace_available: true, external_syscall_trace: false,
      } },
    },
    extensions: { [extensionId]: {
      extension_id: extensionId, version, artifact_identity: { extension_id: extensionId, version, sha256: digest },
      analysis_status: "complete",
      analysis_coverage: {
        status: "complete", required_providers_complete: true,
        providers: { dynamic_sandbox: { required: false, status: "not-applicable", executed: false, policy: "capability-gated-v1", external_syscall_trace: false } },
      },
      ...otherDetail,
    } },
    rules: { policy_version: "policy-1", ruleset_version: "rules-1", rules: [{ rule_id: "rule-1", title: ruleTitle }] },
  };
}

function activate(expected: number, releaseId = "release") {
  sqlite.prepare(`INSERT INTO app_scan_publication_releases
    (id,policy_version,ruleset_version,score_schema_version,scanner_build,expected_reports,report_count_at_activation,active,created_at,activated_at,accuracy_gate_corpus_id,accuracy_gate_corpus_version,accuracy_gate_sha256)
    VALUES(?,?,?,?,?,?,?,1,?,?,?,?,?)`).run(
    releaseId, "policy-1", "rules-1", "2", build, expected, expected, stamp, stamp,
    releaseGate.accuracy_gate_corpus_id, releaseGate.accuracy_gate_corpus_version, releaseGate.accuracy_gate_sha256,
  );
}

function addMember(index: number, options: { extensionId?: string; purpose?: string; report?: unknown; releaseId?: string } = {}) {
  const suffix = String(index).padStart(4, "0");
  const scanId = "scan-" + suffix;
  const jobId = "job-" + suffix;
  const extensionId = options.extensionId ?? "fixture.ext-" + suffix;
  sqlite.prepare("INSERT INTO app_scan_jobs(id,extension_id,version,status,scan_purpose,expected_scanner_build,created_at,updated_at) VALUES(?,?,?,'complete',?,?,?,?)")
    .run(jobId, extensionId, "1.0.0", options.purpose ?? "public_intelligence", build, stamp, stamp);
  sqlite.prepare("INSERT INTO app_scan_reports(scan_id,job_id,extension_id,version,artifact_sha256,report_json,created_at) VALUES(?,?,?,?,?,?,?)")
    .run(scanId, jobId, extensionId, "1.0.0", digest, JSON.stringify(options.report ?? bundle(extensionId)), stamp);
  sqlite.prepare("INSERT INTO app_scan_publication_release_reports(release_id,scan_id,extension_id,version,artifact_sha256) VALUES(?,?,?,?,?)")
    .run(options.releaseId ?? "release", scanId, extensionId, "1.0.0", digest);
}

function seed(actual: number, expected = actual) {
  activate(expected);
  for (let index = 0; index < actual; index++) addMember(index);
}
const pages = () => queries.filter(query => query.kind === "all");
const counts = () => queries.filter(query => query.sql.includes("member_count"));
async function unavailable() {
  const response = await GET();
  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({ source: "unavailable", rules: [] });
  expect(mocks.serviceDb).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.resetAllMocks();
  sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys=ON;");
  for (const name of ["0003_private_guardrails.sql", "0012_scan_publication_releases.sql", "0013_publication_accuracy_gate.sql"]) sqlite.exec(migration(name));
  queries = [];
  pageIndex = 0;
  pageSuccess = true;
  transformPage = rows => rows;
  transformFirst = row => row;
  malformedFirst = false;
  adapter = { prepare: sql => statement(sql) };
  mocks.available.mockReturnValue(true);
  mocks.privateDb.mockReturnValue(adapter);
  mocks.hydrate.mockImplementation(async (_id: string, json: string) => json);
  mocks.serviceDb.mockImplementation(() => { throw new Error("unexpected fallback"); });
});

afterEach(() => sqlite.close());

describe("GET /api/rules bounded D1 cohort", () => {
  it("serves the same catalog only after all pages, using the membership keyset index", async () => {
    seed(35);
    const response = await GET();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      source: "active-publication", scanner_build: build, ruleset_version: "rules-1",
      rules: [{ rule_id: "rule-1", title: "Rule one" }],
    });
    expect(pages().map(page => page.values)).toEqual([
      ["release", "", 16], ["release", "scan-0015", 16], ["release", "scan-0031", 3],
    ]);
    expect(counts().map(query => query.values)).toEqual([["release", 36], ["release", 36]]);
    expect(mocks.hydrate).toHaveBeenCalledTimes(35);
    expect(mocks.hydrate).toHaveBeenNthCalledWith(35, "scan-0034", expect.any(String), adapter);
    expect(mocks.serviceDb).not.toHaveBeenCalled();
    for (const page of pages()) {
      const explain = sqlite.prepare("EXPLAIN QUERY PLAN " + page.sql).all(...page.values);
      expect(explain.map(row => String(row.detail)).join("\n")).toMatch(/SEARCH m USING (?:COVERING )?INDEX .*\(release_id=\? AND scan_id>\?\)/);
      expect(explain.map(row => String(row.detail)).join("\n")).not.toMatch(/USE TEMP B-TREE FOR ORDER BY/);
    }
  });

  it.each([[34, 35], [17, 16]])("rejects mismatched membership count (%i/%i) without reading payloads", async (actual, expected) => {
    seed(actual, expected);
    await unavailable();
    expect(counts()).toHaveLength(1);
    expect(counts()[0].values).toEqual(["release", expected + 1]);
    expect(pages()).toHaveLength(0);
    expect(mocks.hydrate).not.toHaveBeenCalled();
  });

  it("rejects malformed count evidence without coercion", async () => {
    seed(1);
    transformFirst = (row, sql) => sql.includes("member_count") ? { member_count: "1" } : row;
    await unavailable();
    expect(pages()).toHaveLength(0);
  });

  it("rejects an excessive cohort before count or payload lookup", async () => {
    activate(10001);
    await unavailable();
    expect(counts()).toHaveLength(0);
    expect(pages()).toHaveLength(0);
  });

  it("rejects activation count drift before reading members", async () => {
    seed(1);
    sqlite.exec("UPDATE app_scan_publication_releases SET report_count_at_activation=0");
    await unavailable();
    expect(counts()).toHaveLength(0);
  });

  it("rejects an attestation mismatch before reading members", async () => {
    seed(1);
    sqlite.exec("UPDATE app_scan_publication_releases SET accuracy_gate_sha256='invalid'");
    await unavailable();
    expect(counts()).toHaveLength(0);
  });

  it("fails closed on partial page responses before hydration", async () => {
    seed(17);
    transformPage = rows => rows.slice(0, -1);
    await unavailable();
    expect(pages()).toHaveLength(1);
    expect(mocks.hydrate).not.toHaveBeenCalled();
  });

  it.each([false, undefined])("rejects failed or missing D1 success evidence (%s)", async success => {
    seed(1);
    pageSuccess = success;
    await unavailable();
    expect(mocks.hydrate).not.toHaveBeenCalled();
  });

  it("rejects duplicate/nonadvancing scan IDs across pages", async () => {
    seed(18);
    transformPage = (rows, index) => index === 1 ? [{ ...rows[0], scan_id: "scan-0015" }, rows[1]] : rows;
    await unavailable();
    expect(pages()).toHaveLength(2);
    expect(mocks.hydrate).toHaveBeenCalledTimes(16);
  });

  it("rejects case-insensitive duplicate release identities across pages", async () => {
    activate(17);
    addMember(0, { extensionId: "Fixture.Duplicate" });
    for (let index = 1; index < 16; index++) addMember(index);
    addMember(16, { extensionId: "fixture.duplicate" });
    await unavailable();
    expect(mocks.hydrate).toHaveBeenCalledTimes(16);
  });

  it.each(["version", "artifact_sha256", "extension_id"])("rejects mismatched joined report %s before hydration", async column => {
    seed(1);
    // Column names only from the fixed test parameters above.
    sqlite.exec("UPDATE app_scan_reports SET " + column + "='wrong'");
    await unavailable();
    expect(mocks.hydrate).not.toHaveBeenCalled();
  });

  it("does not hydrate private job reports even if membership refers to them", async () => {
    activate(1);
    addMember(0, { purpose: "user_request" });
    await unavailable();
    expect(mocks.hydrate).not.toHaveBeenCalled();
  });

  it("rejects a hydrated bundle whose artifact identity disagrees with its selected row", async () => {
    activate(1);
    addMember(0, { report: bundle("fixture.ext-0000", "1.0.0", { artifact_sha256: "f".repeat(64) }) });
    await unavailable();
    expect(mocks.hydrate).toHaveBeenCalledTimes(1);
  });

  it.each([
    { artifact_sha256: { digest } },
    { artifact_sha256: null },
    { artifact_sha256: "" },
    { artifact_identity: [digest], artifact_sha256: digest },
    { artifact_identity: { extension_id: 1, version: "1.0.0", sha256: digest } },
    { artifact_identity: { extension_id: "fixture.ext-0000", version: false, sha256: digest } },
  ])("rejects an explicitly supplied malformed identity alias: %j", async detail => {
    activate(1);
    addMember(0, { report: bundle("fixture.ext-0000", "1.0.0", detail) });
    await unavailable();
  });

  it("accepts equivalent canonical digest casing without sacrificing exact artifact identity", async () => {
    seed(1);
    sqlite.prepare("UPDATE app_scan_publication_release_reports SET artifact_sha256=?").run(digest.toUpperCase());
    const response = await GET();
    expect(response.status).toBe(200);
    expect(mocks.hydrate).toHaveBeenCalledTimes(1);
  });

  it("rejects missing coverage on a later page rather than serving the first page's catalog", async () => {
    seed(17);
    const incomplete = bundle("fixture.ext-0016", "1.0.0", { analysis_status: "incomplete" });
    sqlite.prepare("UPDATE app_scan_reports SET report_json=? WHERE scan_id=?").run(JSON.stringify(incomplete), "scan-0016");
    await unavailable();
    expect(mocks.hydrate).toHaveBeenCalledTimes(17);
  });

  it("rejects a divergent catalog on the final page", async () => {
    seed(17);
    const different = bundle("fixture.ext-0016", "1.0.0", {}, "Different rule");
    sqlite.prepare("UPDATE app_scan_reports SET report_json=? WHERE scan_id=?").run(JSON.stringify(different), "scan-0016");
    await unavailable();
    expect(mocks.hydrate).toHaveBeenCalledTimes(17);
  });

  it("delegates exact stored marker hydration to the existing historical reader", async () => {
    activate(1);
    const marker = { format: "abscissa-scan-archive-v1", generation: "previous" };
    addMember(0, { report: marker });
    mocks.hydrate.mockResolvedValue(JSON.stringify(bundle("fixture.ext-0000")));
    const response = await GET();
    expect(response.status).toBe(200);
    expect(mocks.hydrate).toHaveBeenCalledWith("scan-0000", JSON.stringify(marker), adapter);
    mocks.hydrate.mockResolvedValue(null);
    await unavailable();
  });

  it("returns unavailable when a new active release supersedes the validated cohort", async () => {
    seed(1);
    mocks.hydrate.mockImplementation(async (_id: string, json: string) => {
      sqlite.exec("UPDATE app_scan_publication_releases SET active=0");
      activate(1, "replacement");
      return json;
    });
    await unavailable();
  });

  it("returns unavailable when cohort cardinality changes during traversal", async () => {
    seed(1);
    mocks.hydrate.mockImplementation(async (_id: string, json: string) => {
      addMember(1);
      return json;
    });
    await unavailable();
    expect(counts()).toHaveLength(2);
  });

  it("returns unavailable on same-ID release attestation drift during traversal", async () => {
    seed(1);
    mocks.hydrate.mockImplementation(async (_id: string, json: string) => {
      sqlite.exec("UPDATE app_scan_publication_releases SET accuracy_gate_corpus_version='2'");
      return json;
    });
    await unavailable();
  });

  it("does not use alternate-provider data when D1 lookup itself fails", async () => {
    transformFirst = () => { throw new Error("storage unavailable"); };
    await unavailable();
  });

  it("does not interpret malformed active-release evidence as genuine absence", async () => {
    malformedFirst = true;
    await unavailable();
  });

  it("preserves the existing Supabase fallback when no active D1 release exists", async () => {
    const release = { id: "other-release", policy_version: "policy-1", ruleset_version: "rules-1",
      score_schema_version: "2", scanner_build: build, ...releaseGate };
    const scan = { id: "other-scan", canonical_report: bundle("supabase.fixture"),
      policy_version: "policy-1", ruleset_version: "rules-1", score_schema_version: "2", scanner_build: build };
    mocks.serviceDb.mockReturnValue({ from: (table: string) => {
      if (table === "scan_publication_releases") return { select: () => ({ eq: () => ({ limit: () => ({ maybeSingle: async () => ({ data: release }) }) }) }) };
      if (table === "scan_publication_release_scans") return { select: () => ({ eq: async () => ({ data: [{ scan_id: "other-scan" }] }) }) };
      if (table === "scans") return { select: () => ({ in: () => ({ eq: async () => ({ data: [scan] }) }) }) };
      throw new Error("unexpected fallback table");
    } });
    const response = await GET();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ source: "active-publication", rules: [{ rule_id: "rule-1" }] });
    expect(mocks.serviceDb).toHaveBeenCalledTimes(1);
    expect(pages()).toHaveLength(0);
  });
});
