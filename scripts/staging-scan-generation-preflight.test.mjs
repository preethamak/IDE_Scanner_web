import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "vitest";
import { runOfflineStagingGenerationCheck, validateOfflineStagingGeneration } from "./staging-scan-generation-preflight.mjs";

const id = n => n.toString(16).padStart(8, "0") + "-0000-4000-8000-000000000000";
function production() {
  return {
    name: "abscissa-web-production",
    d1_databases: [
      { binding: "ABSCISSA_SCAN_DATA", database_name: "abscissa-scan-data", database_id: id(11) },
      { binding: "ABSCISSA_LEGACY_SCAN_DATA", database_name: "abscissa-registry", database_id: id(12) },
      { binding: "ABSCISSA_REGISTRY", database_name: "abscissa-public-catalog-staging", database_id: id(13) },
      { binding: "ABSCISSA_AGENT_DATA", database_name: "abscissa-agent-production", database_id: id(14) },
    ],
  };
}
function workflows() {
  const writer = "abscissa-scan-data";
  const env = "          CLOUDFLARE_SCAN_DATABASE: " + writer + "\n";
  return {
    recover: "          database=" + writer + "\n" + env.repeat(2) + "          --ref main \\\n".repeat(2),
    promote: env.repeat(5) + "          --ref main \\\n".repeat(2),
    catalog: "          npx wrangler d1 execute " + writer + " --remote --json \\\n" + env,
  };
}
function plan() {
  return {
    mode: "offline-staging-scan-generation-v1",
    target: { branch: "staging", worker: "abscissa-web-staging", origin: "https://testui.abscissa.dev" },
    existing_staging: { registry_id: id(1), agent_id: id(2), scan_data_id: id(3) },
    scan_generations: {
      current: { database_id: id(4), database_name: "abscissa-scan-data-staging-v2" },
      previous: { database_id: id(3), database_name: "abscissa-scan-data-staging" },
      legacy: { database_id: id(5), database_name: "abscissa-scan-data-staging-legacy" },
    },
  };
}
const check = (p = plan(), prod = production(), wf = workflows()) =>
  validateOfflineStagingGeneration(p, prod, wf);

test("explicit synthetic staging plan has stable receipt and no activation/config authority", () => {
  const p = plan();
  const original = JSON.stringify(p);
  const result = check(p);
  assert.deepEqual(Object.keys(result).sort(), [
    "activation_authorized", "cloud_identity_verified", "plan_sha256",
    "production_writer_declarations_verified", "status",
  ].sort());
  assert.deepEqual(result, {
    status: "OFFLINE_PLAN_VALID", activation_authorized: false,
    cloud_identity_verified: false, production_writer_declarations_verified: true,
    plan_sha256: result.plan_sha256,
  });
  assert.match(result.plan_sha256, /^[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(p), original);
  assert.equal(check(JSON.parse(original)).plan_sha256, result.plan_sha256);
  p.scan_generations = { legacy: p.scan_generations.legacy, previous: p.scan_generations.previous, current: p.scan_generations.current };
  assert.equal(check(p).plan_sha256, result.plan_sha256);
  p.scan_generations.current.database_id = id(6);
  assert.notEqual(check(p).plan_sha256, result.plan_sha256);
  for (const value of Object.values(p.existing_staging)) {
    assert.equal(JSON.stringify(result).includes(value), false);
  }
});

test("requires exact staging target and offline mode", () => {
  for (const target of [
    { ...plan().target, branch: "main" },
    { ...plan().target, worker: "abscissa-web-production" },
    { ...plan().target, origin: "https://abscissa.dev" },
    { ...plan().target, origin: "https://testui.abscissa.dev/" },
    { ...plan().target, routes: [] },
  ]) {
    assert.throws(() => check({ ...plan(), target }), /offline staging generation target/);
  }
  assert.throws(() => check({ ...plan(), mode: "activate" }), /offline staging generation target/);
  assert.throws(() => check({ ...plan(), credentials: "do-not-print" }), /offline staging generation target/);
});

test("requires exact current, previous and legacy names and canonical UUIDs", () => {
  for (const role of ["current", "previous", "legacy"]) {
    for (const bad of ["", id(10).toUpperCase(), id(7) + " ", "00000000-0000-0000-0000-000000000000", "wrong-id"]) {
      const p = plan();
      p.scan_generations[role].database_id = bad;
      assert.throws(() => check(p), /canonical IDs/);
    }
    const p = plan();
    p.scan_generations[role].database_name = "abscissa-scan-data";
    assert.throws(() => check(p), /staging-only contract/);
  }
  const p = plan();
  delete p.scan_generations.legacy;
  assert.throws(() => check(p), /three scan generations/);
});

test("previous must match existing staging writer; no other shared database identity", () => {
  const wrongPrevious = plan();
  wrongPrevious.scan_generations.previous.database_id = id(9);
  assert.throws(() => check(wrongPrevious), /Previous must match/);
  for (const pair of [["current", "previous"], ["current", "legacy"], ["legacy", "previous"]]) {
    const p = plan();
    p.scan_generations[pair[0]].database_id = p.scan_generations[pair[1]].database_id;
    assert.throws(() => check(p), /distinct/);
  }
  for (const role of ["current", "legacy"]) {
    for (const id of [plan().existing_staging.registry_id, plan().existing_staging.agent_id]) {
      const p = plan();
      p.scan_generations[role].database_id = id;
      assert.throws(() => check(p), /distinct/);
    }
  }
  const p = plan();
  p.existing_staging.agent_id = p.existing_staging.registry_id;
  assert.throws(() => check(p), /distinct canonical staging/);
});

test("rejects every checked-in production database ID in every staging role", () => {
  for (const db of production().d1_databases) {
    for (const role of ["current", "previous", "legacy"]) {
      const p = plan();
      p.scan_generations[role].database_id = db.database_id;
      if (role === "previous") p.existing_staging.scan_data_id = db.database_id;
      assert.throws(() => check(p), /Production D1 resources/);
    }
    for (const role of ["agent_id", "registry_id"]) {
      const p = plan();
      p.existing_staging[role] = db.database_id;
      assert.throws(() => check(p), /Production D1 resources/);
    }
  }
});

test("additional production and preview database IDs are blocked", () => {
  const prod = production();
  prod.d1_databases.push({ binding: "OTHER_DATA", database_name: "other-production-db", database_id: id(21), preview_database_id: id(22) });
  const p = plan();
  for (const blocked of [id(21), id(22)]) {
    p.scan_generations.current.database_id = blocked;
    assert.throws(() => check(p, prod), /Production D1 resources/);
  }
});

test("missing, ambiguous or changed production binding declarations fail closed", () => {
  const variants = [];
  const changedName = production();
  changedName.d1_databases[0].database_name = "different-name";
  variants.push(changedName);
  const changedId = production();
  changedId.d1_databases[0].database_id = changedId.d1_databases[1].database_id;
  variants.push(changedId);
  const missing = production();
  missing.d1_databases.pop();
  variants.push(missing);
  variants.push({ ...production(), name: "abscissa-web-staging" });
  for (const bad of variants) assert.throws(() => check(plan(), bad), /production D1|Production D1/);
});

test("writer declaration drift, missing or extra targets fail closed", () => {
  for (const file of ["recover", "promote", "catalog"]) {
    const wf = workflows();
    wf[file] = wf[file].replace("abscissa-scan-data", "abscissa-scan-data-staging-v2");
    assert.throws(() => check(plan(), production(), wf), /Production scan-writer declarations changed/);
    const extra = workflows();
    extra[file] += "\nCLOUDFLARE_SCAN_DATABASE: abscissa-scan-data\n";
    assert.throws(() => check(plan(), production(), extra), /Production scan-writer declarations changed/);
    const missing = workflows();
    delete missing[file];
    assert.throws(() => check(plan(), production(), missing), /Missing production workflow source/);
  }
  for (const file of ["recover", "promote"]) {
    const changedBranch = workflows();
    changedBranch[file] = changedBranch[file].replace("--ref main", "--ref staging");
    assert.throws(() => check(plan(), production(), changedBranch), /Production scan-writer declarations changed/);
  }
  const wf = workflows();
  wf.recover = wf.recover.replace("database=abscissa-scan-data", "database=$SCAN_DATABASE");
  assert.throws(() => check(plan(), production(), wf), /Production scan-writer declarations changed/);
});

test("no reads without explicit CLI flag; malformed JSON does not leak content", () => {
  let reads = 0;
  const reader = () => { reads++; throw new Error("should not read"); };
  for (const args of [[], ["--activate"], ["--check", "--activate"]]) {
    assert.throws(() => runOfflineStagingGenerationCheck(args, reader, reader, reader), /Use --check/);
  }
  assert.equal(reads, 0);
  assert.throws(() => runOfflineStagingGenerationCheck(["--check"], () => '{"secret":"unclosed', reader, reader),
    { message: "Invalid staging plan JSON." });
  assert.equal(reads, 0);
});

test("explicit CLI checks only known checked-in metadata and does not produce Wrangler config", () => {
  const wf = workflows();
  const paths = {
    "wrangler.jsonc": JSON.stringify(production()),
    ".github/workflows/recover-publication-cohort.yml": wf.recover,
    ".github/workflows/promote-publication.yml": wf.promote,
    ".github/workflows/catalog-refresh.yml": wf.catalog,
  };
  const seen = [];
  const result = runOfflineStagingGenerationCheck(["--check"], () => JSON.stringify(plan()), path => {
    seen.push(path);
    assert.ok(Object.hasOwn(paths, path));
    return paths[path];
  }, JSON.parse);
  assert.deepEqual(seen, Object.keys(paths));
  assert.deepEqual(result, check());
  assert.equal(Object.hasOwn(result, "d1_databases"), false);
});

test("explicit CLI process validates the current checked-in metadata and exits without activation", () => {
  const script = fileURLToPath(new URL("./staging-scan-generation-preflight.mjs", import.meta.url));
  const result = spawnSync(process.execPath, [script, "--check"], {
    input: JSON.stringify(plan()), encoding: "utf8", timeout: 15000,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  const receipt = JSON.parse(result.stdout);
  assert.equal(receipt.status, "OFFLINE_PLAN_VALID");
  assert.equal(receipt.activation_authorized, false);
  assert.equal(receipt.cloud_identity_verified, false);
  assert.equal(receipt.production_writer_declarations_verified, true);
  assert.match(receipt.plan_sha256, /^[a-f0-9]{64}$/);
  assert.equal(Object.hasOwn(receipt, "d1_databases"), false);
});

test("CLI process refuses to run without --check", () => {
  const script = fileURLToPath(new URL("./staging-scan-generation-preflight.mjs", import.meta.url));
  const result = spawnSync(process.execPath, [script], {
    input: JSON.stringify(plan()), encoding: "utf8", timeout: 15000,
  });
  assert.equal(result.error, undefined);
  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /Use --check/);
});
