import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const schema = read("d1/team-badge-identity-rehearsal/schema.sql");
const supabase = read("supabase/team-badge-identity-rehearsal/schema.sql");
const now = "2026-12-31T12:00:00.000Z";
const extension = "fixture.test";
const version = "1.0.0";
const digest = "a".repeat(64);

function database(dir) {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys=ON");
  // Real private/badge base schemas and the current operational extension.
  // This is targeted fixture parity, not a complete deployed-schema audit.
  for (const path of ["0003_private_guardrails.sql", "0008_team_badges.sql", "0009_team_badge_operational_fields.sql"]) {
    db.exec(read("d1/" + dir + "/" + path));
  }
  db.prepare("INSERT INTO app_users(id,email,provider_subject,created_at,updated_at) VALUES(?,?,?,?,?)")
    .run("owner", "owner@example.invalid", "owner-subject", now, now);
  db.prepare("INSERT INTO app_teams(id,name,slug,created_by,created_at) VALUES(?,?,?,?,?)")
    .run("team", "Fixture Team", "fixture-team", "owner", now);
  db.prepare("INSERT INTO app_team_members VALUES(?,?,?,?)").run("team", "owner", "owner", now);
  return db;
}

function report(db, suffix, artifact = digest) {
  db.prepare("INSERT INTO app_scan_jobs(id,extension_id,version,status,requested_by,created_at,updated_at) VALUES(?,?,?,'complete',?,?,?)")
    .run("job-" + suffix, extension, version, "owner", now, now);
  db.prepare("INSERT INTO app_scan_reports(scan_id,job_id,extension_id,version,artifact_sha256,report_json,created_at) VALUES(?,?,?,?,?,?,?)")
    .run("scan-" + suffix, "job-" + suffix, extension, version, artifact, "{}", now);
}

function badge(db, suffix, options = {}) {
  const { key = "fixture-key-" + suffix, status = "ready", visibility = "public", scan = null, artifact = null } = options;
  db.prepare(`INSERT INTO app_team_badges(
    id,team_id,extension_id,badge_key,display_name,version,scan_id,scan_job_id,artifact_sha256,
    public_token,visibility,status,revoked_at,created_by,created_at,updated_at,capability_assessment)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run("badge-" + suffix, "team", extension, key, "Fixture", version,
      scan ? "scan-" + scan : null, scan ? "job-" + scan : null, artifact,
      "test-token-" + suffix, visibility, status, status === "revoked" ? now : null, "owner", now, now, "{}");
}

function legacySeed(db) {
  report(db, "legacy");
  badge(db, "public", { key: extension + "@" + version, scan: "legacy", artifact: digest });
  badge(db, "private", { visibility: "private", scan: "legacy", artifact: digest, status: "stale" });
  badge(db, "revoked", { visibility: "private", scan: "legacy", artifact: digest, status: "revoked" });
  badge(db, "pending", { status: "pending" });
  badge(db, "failed", { status: "failed" });
}

function snapshot(db) {
  // Include table definitions and metadata, not just selected badge fields:
  // preservation means untouched scan, badge, token, status and membership rows.
  const tables = ["app_team_badges", "app_team_members", "app_scan_reports", "app_scan_jobs", "app_teams"];
  const result = {};
  for (const name of tables) result[name] = db.prepare("SELECT * FROM " + name + " ORDER BY rowid").all();
  result.schema = db.prepare("SELECT name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name").all();
  return result;
}

function binding(db, suffix, overrides = {}) {
  const row = {
    badge_id: "badge-" + suffix, scan_id: "scan-" + suffix,
    registry: "vs-marketplace", extension_id: extension, version,
    target_platform: "linux-x64", artifact_sha256: digest, ...overrides,
  };
  return db.prepare("INSERT INTO app_team_badge_release_bindings VALUES(?,?,?,?,?,?,?)")
    .run(row.badge_id, row.scan_id, row.registry, row.extension_id, row.version, row.target_platform, row.artifact_sha256);
}

function existingSnapshot(db) {
  const value = snapshot(db);
  value.schema = value.schema.filter(row => !row.name.startsWith("app_team_badge_release_bindings"));
  return value;
}

for (const dir of ["migrations", "migrations-registry"]) {
  describe("offline badge identity sidecar / " + dir, () => {
    it("leaves every legacy field, schema, token, ACL row and scan untouched", () => {
      const db = database(dir);
      try {
        legacySeed(db);
        const before = snapshot(db);
        db.exec(schema);
        expect(existingSnapshot(db)).toEqual(before);
        expect(db.prepare("SELECT count(*) AS n FROM app_team_badge_release_bindings").get().n).toBe(0);
        // A current catalog/watch match or an old report/digest is not provider proof.
        expect(db.prepare("SELECT COUNT(*) AS n FROM app_team_badges b LEFT JOIN app_team_badge_release_bindings i ON i.badge_id=b.id WHERE i.badge_id IS NULL").get().n).toBe(5);
        // The old unique key remains a constraint, not a provider-aware issuer.
        expect(() => badge(db, "collision", { key: extension + "@" + version })).toThrow();
        expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
      } finally { db.close(); }
    });

    it("represents separate synthetic provider/platform/digest candidates without rekeying old badges", () => {
      const db = database(dir);
      try {
        legacySeed(db);
        const before = db.prepare("SELECT * FROM app_team_badges ORDER BY id").all();
        db.exec(schema);
        // These arbitrary fixture-only keys are not a proposed badge-key algorithm.
        const variants = [
          ["market", "vs-marketplace", "linux-x64", digest],
          ["open", "openvsx", "linux-x64", "b".repeat(64)],
          ["windows", "vs-marketplace", "win32-x64", digest],
          ["replacement", "vs-marketplace", "linux-x64", "c".repeat(64)],
        ];
        for (const [suffix, registry, target_platform, artifact_sha256] of variants) {
          report(db, suffix, artifact_sha256);
          badge(db, suffix, { scan: suffix, artifact: artifact_sha256 });
          binding(db, suffix, { registry, target_platform, artifact_sha256 });
        }
        expect(db.prepare("SELECT registry,target_platform,artifact_sha256 FROM app_team_badge_release_bindings ORDER BY badge_id").all())
          .toEqual([...variants].sort((a,b) => a[0].localeCompare(b[0])).map(([, registry, target_platform, artifact_sha256]) => ({ registry, target_platform, artifact_sha256 })));
        expect(db.prepare("SELECT * FROM app_team_badges WHERE id IN ('badge-public','badge-private','badge-revoked','badge-pending','badge-failed') ORDER BY id").all()).toEqual(before);
        // A second structurally valid candidate cannot overwrite a badge binding;
        // no conflict-handling or per-team exact-artifact uniqueness is implied.
        expect(() => binding(db, "market", { registry: "openvsx" })).toThrow();
        expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
      } finally { db.close(); }
    });

    it("rejects missing, ambiguous and malformed candidate identity fields", () => {
      const db = database(dir);
      try {
        report(db, "new");
        badge(db, "new", { scan: "new", artifact: digest });
        db.exec(schema);
        const invalid = [
          {registry:null}, {registry:"marketplace"}, {registry:""}, {registry:"unknown"},
          {extension_id:null}, {extension_id:"Fixture.test"}, {extension_id:"fixture"},
          {extension_id:".fixture"}, {extension_id:"fixture."}, {extension_id:"fixture. a"},
          {extension_id:"fixture." + "a".repeat(249)}, {extension_id:"fixture.test" + String.fromCharCode(0) + "junk"},
          {version:null}, {version:""}, {version:"1.0.0 "}, {version:"a".repeat(65)}, {version:"1" + String.fromCharCode(0) + "junk"},
          {target_platform:null}, {target_platform:""}, {target_platform:"linux-x64 "},
          {target_platform:"unknown"}, {target_platform:"unspecified"}, {target_platform:"none"}, {target_platform:"null"},
          {target_platform:"LINUX-X64"}, {target_platform:"-x64"}, {target_platform:"a".repeat(65)},
          {target_platform:"linux-x64" + String.fromCharCode(0) + "junk"},
          {artifact_sha256:null}, {artifact_sha256:"a".repeat(63)}, {artifact_sha256:"A".repeat(64)},
          {artifact_sha256:"g".repeat(64)}, {artifact_sha256:digest + String.fromCharCode(0) + "junk"},
          {badge_id:"missing"}, {scan_id:"missing"}, {scan_id:null},
        ];
        for (const fields of invalid) expect(() => binding(db, "new", fields)).toThrow();
        expect(db.prepare("SELECT COUNT(*) AS n FROM app_team_badge_release_bindings").get().n).toBe(0);
        binding(db, "new");
        expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
      } finally { db.close(); }
    });

    it("does not confuse structural binding existence with verified provenance", () => {
      const db = database(dir);
      try {
        report(db, "intended");
        report(db, "unrelated", "b".repeat(64));
        badge(db, "candidate", { scan: "intended", artifact: digest });
        db.exec(schema);
        // A syntactically shaped candidate referencing an existing but different
        // report still satisfies these foreign keys. No current reader may use it.
        binding(db, "candidate", {
          scan_id: "scan-unrelated", target_platform: "invented-platform",
          artifact_sha256: "c".repeat(64),
        });
        const row = db.prepare(`SELECT b.scan_id AS badge_scan, i.scan_id AS candidate_scan,
          i.artifact_sha256 AS candidate_digest, r.artifact_sha256 AS report_digest
          FROM app_team_badges b JOIN app_team_badge_release_bindings i ON i.badge_id=b.id
          JOIN app_scan_reports r ON r.scan_id=i.scan_id`).get();
        expect(row).toMatchObject({
          badge_scan: "scan-intended", candidate_scan: "scan-unrelated",
          candidate_digest: "c".repeat(64), report_digest: "b".repeat(64),
        });
      } finally { db.close(); }
    });

    it("retains old deletion semantics and does not let a report-less sidecar survive", () => {
      const db = database(dir);
      try {
        legacySeed(db);
        report(db,"new");
        badge(db,"new",{scan:"new",artifact:digest});
        db.exec(schema);
        binding(db,"new");
        db.prepare("DELETE FROM app_scan_reports WHERE scan_id=?").run("scan-new");
        expect(db.prepare("SELECT count(*) AS n FROM app_team_badge_release_bindings").get().n).toBe(0);
        expect(db.prepare("SELECT scan_id,public_token,status FROM app_team_badges WHERE id=?").get("badge-new"))
          .toMatchObject({scan_id:null,public_token:"test-token-new",status:"ready"});
        expect(db.prepare("SELECT status,visibility,revoked_at FROM app_team_badges WHERE id=?").get("badge-revoked"))
          .toMatchObject({status:"revoked",visibility:"private",revoked_at:now});
        expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
      } finally { db.close(); }
    });
  });
}

describe("inactive migration discovery", () => {
  it("keeps the rehearsal tables outside application migration directories", () => {
    const dirs = ["d1/migrations", "d1/migrations-registry", "d1/migrations-agent",
      "d1/migrations-catalog", "supabase/migrations"];
    for (const dir of dirs) {
      const names = readdirSync(new URL("../" + dir + "/", import.meta.url));
      for (const file of names.filter(name => name.endsWith(".sql"))) {
        expect(read(dir + "/" + file)).not.toMatch(/\b(?:app_)?team_badge_release_bindings\b/i);
      }
    }
  });
});

describe("inactive Supabase proposal", () => {
  it("does not put candidate identity into the already client-writable legacy table", () => {
    // Static guard only. Actual PostgreSQL privilege checks, including default
    // grants and a denied client insert, are in verify-local.sql.
    const sql = supabase.replace(/^--.*$/gm, "").toLowerCase();
    expect(sql).toMatch(/create table public\.team_badge_release_bindings\s*\(/);
    expect(sql).toMatch(/alter table public\.team_badge_release_bindings enable row level security;/);
    expect(sql).toMatch(/revoke all on public\.team_badge_release_bindings from public, anon, authenticated, service_role;/);
    expect(sql).not.toMatch(/\b(grant|create policy|create function|insert into|update|delete from)\b/);
    expect(sql).not.toMatch(/alter table public\.team_badges\b/);
  });
});
