import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

type Value = string | number | null;
type Row = Record<string, unknown>;
type FixtureDb = {
  exec(sql: string): void;
  close(): void;
  prepare(sql: string): { get(...values: Value[]): Row | undefined; all(...values: Value[]): Row[]; run(...values: Value[]): { changes: number } };
};
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: new (name: string) => FixtureDb };
const build = "a".repeat(40);
const ts = "2026-12-01T00:00:00.000Z";
const extension = "publisher.extension";
type Identity = { registry: string; extension: string; version: string; platform: string; build: string; purpose: string };
const identity: Identity = { registry: "vs-marketplace", extension, version: "1.0.0", platform: "universal", build, purpose: "public_intelligence" };

let db: FixtureDb;
beforeEach(() => {
  db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys=ON");
  db.exec(readFileSync(new URL("../d1/migrations/0003_private_guardrails.sql", import.meta.url), "utf8"));
  db.exec(readFileSync(new URL("../d1/fresh-scan-generation/provider-job-identity-rehearsal.sql", import.meta.url), "utf8"));
});
afterEach(() => db.close());

function transaction<T>(fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try { const result = fn(); db.exec("COMMIT"); return result; }
  catch (error) { db.exec("ROLLBACK"); throw error; }
}
function parent(job: string, options: Partial<Identity> = {}) {
  const x = { ...identity, ...options };
  db.prepare("INSERT INTO app_scan_jobs(id,extension_id,version,scan_purpose,expected_scanner_build,target_platform,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)")
    .run(job,x.extension,x.version,x.purpose,x.build,x.platform,ts,ts);
}
function sidecar(job: string, options: Partial<Identity> = {}) {
  const x = { ...identity, ...options };
  db.prepare("INSERT INTO app_fresh_scan_job_identity(job_id,registry,extension_id,version,target_platform,scanner_build,scan_purpose) VALUES(?,?,?,?,?,?,?)")
    .run(job,x.registry,x.extension,x.version,x.platform,x.build,x.purpose);
}
function create(job: string, options: Partial<Identity> = {}) {
  parent(job, options);
  sidecar(job, options);
  db.prepare("INSERT INTO app_scan_job_events(job_id,stage,event_type,created_at) VALUES(?,'queued','canonical_created',?)").run(job,ts);
}
function snapshot() {
  return {
    jobs: db.prepare("SELECT * FROM app_scan_jobs ORDER BY id").all(),
    identities: db.prepare("SELECT * FROM app_fresh_scan_job_identity ORDER BY job_id").all(),
    events: db.prepare("SELECT * FROM app_scan_job_events ORDER BY id").all(),
  };
}
function candidates() {
  return db.prepare("SELECT id,extension_id,registry,version,target_platform,expected_scanner_build,scan_purpose FROM app_fresh_provider_claim_candidates ORDER BY id").all();
}

describe("inactive provider-qualified admission using actual private job schema", () => {
  it("keeps same bare release on two registries and two Marketplace platforms distinct", () => {
    transaction(() => {
      create("m1"); create("o1", { registry: "openvsx" }); create("m2", { platform: "linux-x64" });
    });
    expect(candidates()).toEqual([
      { id:"m1", extension_id:extension, registry:"vs-marketplace", version:"1.0.0", target_platform:"universal", expected_scanner_build:build, scan_purpose:"public_intelligence" },
      { id:"m2", extension_id:extension, registry:"vs-marketplace", version:"1.0.0", target_platform:"linux-x64", expected_scanner_build:build, scan_purpose:"public_intelligence" },
      { id:"o1", extension_id:extension, registry:"openvsx", version:"1.0.0", target_platform:"universal", expected_scanner_build:build, scan_purpose:"public_intelligence" },
    ]);
  });
  it("rejects same active slot including conflicting scanner build or purpose, rolling back the whole new cohort", () => {
    transaction(() => create("original"));
    const before = snapshot();
    for (const differing of [{}, { build:"b".repeat(40) }, { purpose:"benchmark" }]) {
      expect(() => transaction(() => {
        create("independent", { registry:"openvsx" });
        create("duplicate", differing);
      })).toThrow(/active slot occupied/);
      expect(snapshot()).toEqual(before);
    }
  });
  it("refuses orphan, mismatched and terminal parent identity and malformed target shape without leaked parent writes", () => {
    const before = snapshot();
    expect(() => transaction(() => sidecar("absent"))).toThrow();
    for (const changed of [{ extension:"wrong.extension" }, { version:"1.0.1" }, { platform:"linux-x64" }, { build:"b".repeat(40) }, { purpose:"benchmark" }]) {
      expect(() => transaction(() => { parent("bad"); sidecar("bad", changed); })).toThrow(/parent mismatch/);
      expect(snapshot()).toEqual(before);
    }
    for (const bad of [{ registry:"unknown" }, { registry:"openvsx", platform:"linux-x64" }, { extension:"Publisher.extension" }, { extension:"bad.ext\n" }, { version:"1.0.0\n" }, { extension:"publisher.extension\0suffix" }, { version:"1.0.0\0suffix" }, { platform:"Universal" }, { build:"A".repeat(40) }]) {
      expect(() => transaction(() => create("bad", bad))).toThrow();
      expect(snapshot()).toEqual(before);
    }
    expect(() => transaction(() => { parent("bad"); db.prepare("UPDATE app_scan_jobs SET status='complete' WHERE id='bad'").run(); sidecar("bad"); })).toThrow(/parent mismatch/);
    expect(snapshot()).toEqual(before);
  });
  it("provides provider only from exact claim join, never an unqualified row or guess", () => {
    transaction(() => { parent("legacy"); create("qualified"); });
    expect(candidates().map(x => x.id)).toEqual(["qualified"]);
    const claimed = db.prepare("UPDATE app_scan_jobs SET status='running', runner_id='fixture',github_run_id=7,attempt_count=attempt_count+1 WHERE id=(SELECT id FROM app_fresh_provider_claim_candidates WHERE id=? AND expected_scanner_build=?) RETURNING id")
      .get("qualified",build);
    expect(claimed?.id).toBe("qualified");
    expect(db.prepare("SELECT registry FROM app_fresh_scan_job_identity WHERE job_id=?").get("qualified")?.registry).toBe("vs-marketplace");
    expect(candidates()).toEqual([]);
    expect(db.prepare("SELECT status FROM app_scan_jobs WHERE id='legacy'").get()?.status).toBe("queued");
  });
  it("immutable binding prevents rebind, but terminal slot can admit new work and cannot resurrect over its successor", () => {
    transaction(() => create("original"));
    const before = snapshot();
    expect(() => db.prepare("UPDATE app_fresh_scan_job_identity SET registry='openvsx' WHERE job_id='original'").run()).toThrow(/immutable/);
    expect(() => db.prepare("UPDATE app_scan_jobs SET expected_scanner_build=? WHERE id='original'").run("b".repeat(40))).toThrow(/rebind forbidden/);
    expect(snapshot()).toEqual(before);
    db.prepare("UPDATE app_scan_jobs SET status='complete' WHERE id='original'").run();
    transaction(() => create("next"));
    expect(() => db.prepare("UPDATE app_scan_jobs SET status='queued' WHERE id='original'").run()).toThrow(/slot occupied/);
    expect(candidates().map(x => x.id)).toEqual(["next"]);
  });
  it("blocks direct deletion and INSERT OR REPLACE on sidecar or parent; whole-parent cascade is explicit", () => {
    transaction(() => create("original"));
    const before = snapshot();
    expect(() => db.prepare("DELETE FROM app_fresh_scan_job_identity WHERE job_id='original'").run()).toThrow(/immutable/);
    expect(() => db.prepare("INSERT OR REPLACE INTO app_fresh_scan_job_identity(job_id,registry,extension_id,version,target_platform,scanner_build,scan_purpose) VALUES('original','openvsx',?,?,?,?,?)")
      .run(extension,identity.version,identity.platform,build,identity.purpose)).toThrow(/immutable/);
    expect(() => sidecar("original")).toThrow(/immutable/);
    expect(() => db.prepare("INSERT OR REPLACE INTO app_scan_jobs(id,extension_id,version,created_at,updated_at) VALUES('original',?,?,?,?)")
      .run(extension,identity.version,ts,ts)).toThrow(/rebind forbidden/);
    expect(snapshot()).toEqual(before);
    parent("unqualified");
    const withUnqualified = snapshot();
    expect(() => db.prepare("UPDATE OR REPLACE app_scan_jobs SET id='original' WHERE id='unqualified'").run()).toThrow(/rebind forbidden/);
    expect(snapshot()).toEqual(withUnqualified);
    db.prepare("DELETE FROM app_scan_jobs WHERE id='unqualified'").run();
    // Whole-parent deletion is only a synthetic fixture to verify FK semantics.
    // It does not authorize deleting a real job or define retention.
    expect(db.prepare("DELETE FROM app_scan_jobs WHERE id='original'").run().changes).toBe(1);
    expect(snapshot()).toEqual({ jobs: [], identities: [], events: [] });
  });
});
