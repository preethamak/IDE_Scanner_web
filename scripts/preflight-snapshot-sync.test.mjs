import { test } from "vitest";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { preflightSnapshot } from "./preflight-snapshot-sync.mjs";

const SNAPSHOT = "public/registry-snapshot.json";

function fixture(runFixture) {
  const directory = mkdtempSync(join(tmpdir(), "snapshot-preflight-"));
  const origin = join(directory, "origin.git");
  const writer = join(directory, "writer");
  const operator = join(directory, "operator");
  const git = (cwd, ...args) => execFileSync("git", args, {
    cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
  });
  const write = (path, data) => writeFileSync(join(writer, path), data);
  const commit = (message) => {
    git(writer, "add", "-A");
    git(writer, "commit", "-m", message);
    return git(writer, "rev-parse", "HEAD").trim();
  };
  const publish = (branch) => git(writer, "push", "origin", "HEAD:refs/heads/" + branch);
  try {
    git(directory, "init", "--bare", "--initial-branch=main", origin);
    git(directory, "init", "--initial-branch=main", writer);
    git(writer, "config", "user.name", "Fixture");
    git(writer, "config", "user.email", "fixture@example.invalid");
    mkdirSync(join(writer, "public"));
    write(SNAPSHOT, '{"revision":"initial"}\n');
    write("app.js", "export const version = 1;\n");
    const base = commit("Initial");
    git(writer, "remote", "add", "origin", origin);
    publish("main");
    git(writer, "switch", "-c", "staging");
    write("app.js", "export const version = 2;\n");
    const staging = commit("Staging feature");
    publish("staging");
    git(writer, "switch", "main");
    write(SNAPSHOT, '{"revision":"refresh-1"}\n');
    const main = commit("First generated refresh");
    publish("main");
    git(directory, "clone", "--branch", "staging", origin, operator);
    runFixture({
      base, main, staging, writer, origin, operator, git, write, commit, publish,
      inspect: (options = {}) => preflightSnapshot({ cwd: operator, ...options }),
      branch: () => git(operator, "switch", "-c", "snapshot-sync/fixture"),
      status: () => git(operator, "status", "--porcelain=v1"),
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test("detects main-only snapshot drift without changing operator index, worktree, or refs", () => fixture(f => {
  const refs = f.git(f.operator, "show-ref");
  const result = f.inspect();
  assert.equal(result.state, "snapshot-sync-required");
  assert.equal(result.main, f.main);
  assert.equal(result.staging, f.staging);
  assert.equal(result.base, f.base);
  assert.equal(f.status(), "");
  assert.equal(readFileSync(join(f.operator, SNAPSHOT), "utf8"), '{"revision":"initial"}\n');
  assert.equal(f.git(f.operator, "show-ref"), refs);
}));

test("prepares only the exact main mirror on the exact clean isolated staging branch", () => fixture(f => {
  f.branch();
  const result = f.inspect({ expected: { main: f.main, staging: f.staging }, prepare: true });
  assert.equal(result.state, "prepared-local-only");
  assert.equal(f.status(), "M  " + SNAPSHOT + "\n");
  assert.equal(f.git(f.operator, "rev-parse", ":" + SNAPSHOT).trim(), result.mainBlob);
  assert.equal(readFileSync(join(f.operator, "app.js"), "utf8"), "export const version = 2;\n");
  assert.equal(f.git(f.operator, "rev-parse", "HEAD").trim(), f.staging);
  assert.equal(f.git(f.origin, "rev-parse", "refs/heads/main").trim(), f.main);
  assert.equal(f.git(f.origin, "rev-parse", "refs/heads/staging").trim(), f.staging);
}));

test("accepts a previous exact main mirror on staging, even when the merge base predates that mirror", () => fixture(f => {
  f.git(f.writer, "switch", "staging");
  f.git(f.writer, "restore", "--source=" + f.main, "--", SNAPSHOT);
  const staged = f.commit("Prior main mirror");
  f.publish("staging");
  assert.equal(f.inspect().state, "snapshot-aligned");
  f.git(f.writer, "switch", "main");
  f.write(SNAPSHOT, '{"revision":"refresh-2"}\n');
  const latest = f.commit("Second generated refresh");
  f.publish("main");
  const result = f.inspect();
  assert.equal(result.state, "snapshot-sync-required");
  assert.equal(result.main, latest);
  assert.equal(result.staging, staged);
  assert.equal(f.status(), "");
}));

test("handles a previous staging promotion with main's merge commit and later main refresh", () => fixture(f => {
  f.git(f.writer, "switch", "staging");
  f.git(f.writer, "restore", "--source=" + f.main, "--", SNAPSHOT);
  const promoted = f.commit("Prior mirror on staging");
  f.publish("staging");
  f.git(f.writer, "switch", "main");
  f.git(f.writer, "merge", "--no-ff", "staging", "-m", "Promote tested staging");
  f.publish("main");
  f.git(f.writer, "switch", "staging");
  f.write("app.js", "export const version = 3;\n");
  const staging = f.commit("Next staged change");
  f.publish("staging");
  f.git(f.writer, "switch", "main");
  f.write(SNAPSHOT, '{"revision":"after-promotion"}\n');
  const main = f.commit("New generated refresh");
  f.publish("main");
  const result = f.inspect();
  assert.equal(result.state, "snapshot-sync-required");
  assert.equal(result.base, promoted);
  assert.equal(result.staging, staging);
  assert.equal(result.main, main);
}));

test("blocks main-only code drift rather than silently copying the mirror", () => fixture(f => {
  f.write("unexpected.js", "export const surprise = true;\n");
  f.commit("Unreviewed main code");
  f.publish("main");
  assert.equal(f.inspect().state, "blocked-main-code-drift");
  assert.equal(f.status(), "");
}));

test("blocks an independently changed staging snapshot", () => fixture(f => {
  f.git(f.writer, "switch", "staging");
  f.write(SNAPSHOT, '{"revision":"other-staging-data"}\n');
  f.commit("Independent staging snapshot");
  f.publish("staging");
  assert.equal(f.inspect().state, "blocked-independent-staging-snapshot");
  assert.equal(f.status(), "");
}));

test("rejects a symlink or deleted main mirror", () => fixture(f => {
  rmSync(join(f.writer, SNAPSHOT));
  symlinkSync("../app.js", join(f.writer, SNAPSHOT));
  f.commit("Symlink mirror");
  f.publish("main");
  assert.throws(() => f.inspect(), /tracked, regular registry snapshot/);
  assert.equal(f.status(), "");
}));

test("rejects an outdated plan when the catalog or staging advances", () => fixture(f => {
  f.branch();
  const expected = { main: f.main, staging: f.staging };
  f.write(SNAPSHOT, '{"revision":"refresh-2"}\n');
  f.commit("Refresh after preflight");
  f.publish("main");
  assert.throws(() => f.inspect({ expected, prepare: true }), /origin main or staging advanced/i);
  f.git(f.writer, "switch", "staging");
  f.write("app.js", "export const version = 3;\n");
  f.commit("Staging changed");
  f.publish("staging");
  const latestMain = f.git(f.origin, "rev-parse", "refs/heads/main").trim();
  assert.throws(() => f.inspect({ expected: { main: latestMain, staging: f.staging }, prepare: true }), /origin main or staging advanced/i);
  assert.equal(f.status(), "");
}));

test("rejects a remote catalog refresh during the exact Git object fetch and classification", () => fixture(f => {
  f.branch();
  let sawFetch = false;
  const git = (...args) => {
    const response = f.git(f.operator, ...args);
    if (args[0] === "fetch") {
      sawFetch = true;
      f.write(SNAPSHOT, '{"revision":"refresh-during-fetch"}\n');
      f.commit("Concurrent catalog refresh");
      f.publish("main");
    }
    return response;
  };
  assert.throws(() => preflightSnapshot({ cwd: f.operator, expected: { main: f.main, staging: f.staging }, prepare: true }, git), /origin main or staging advanced/i);
  assert.equal(sawFetch, true);
  assert.equal(f.status(), "");
}));

test("does not report success if staging advances during local preparation", () => fixture(f => {
  f.branch();
  let sawRestore = false;
  const git = (...args) => {
    const response = f.git(f.operator, ...args);
    if (args[0] === "restore") {
      sawRestore = true;
      f.git(f.writer, "switch", "staging");
      f.write("app.js", "export const version = 3;\n");
      f.commit("Concurrent staging feature");
      f.publish("staging");
    }
    return response;
  };
  assert.throws(() => preflightSnapshot({ cwd: f.operator, expected: { main: f.main, staging: f.staging }, prepare: true }, git), /origin main or staging advanced/i);
  assert.equal(sawRestore, true);
  assert.equal(f.status(), "M  " + SNAPSHOT + "\n");
  assert.equal(f.git(f.operator, "rev-parse", "HEAD").trim(), f.staging);
}));

test("refuses direct branches, dirty branches, and hidden mirror status", () => fixture(f => {
  const options = { expected: { main: f.main, staging: f.staging }, prepare: true };
  assert.throws(() => f.inspect(options), /clean snapshot-sync/);
  f.branch();
  writeFileSync(join(f.operator, "app.js"), "local edits\n");
  assert.throws(() => f.inspect(options), /clean snapshot-sync/);
  assert.equal(readFileSync(join(f.operator, "app.js"), "utf8"), "local edits\n");
  f.git(f.operator, "restore", "--", "app.js");
  f.git(f.operator, "update-index", "--assume-unchanged", SNAPSHOT);
  assert.throws(() => f.inspect(options), /clean snapshot-sync/);
  f.git(f.operator, "update-index", "--no-assume-unchanged", SNAPSHOT);
  f.git(f.operator, "update-index", "--assume-unchanged", "app.js");
  assert.throws(() => f.inspect(options), /clean snapshot-sync/);
  f.git(f.operator, "update-index", "--no-assume-unchanged", "app.js");
  f.git(f.operator, "update-index", "--skip-worktree", "app.js");
  assert.throws(() => f.inspect(options), /clean snapshot-sync/);
  assert.equal(readFileSync(join(f.operator, SNAPSHOT), "utf8"), '{"revision":"initial"}\n');
}));

test("fails closed if remote evidence cannot be obtained or expected SHAs are invalid", () => fixture(f => {
  assert.throws(() => f.inspect({ prepare: true }), /both expected origin SHAs/);
  assert.throws(() => f.inspect({ expected: { main: f.main + "\n", staging: f.staging } }), /complete SHA-1/);
  f.git(f.operator, "remote", "set-url", "origin", join(f.operator, "missing.git"));
  assert.throws(() => f.inspect(), /Git could not complete ls-remote/);
  assert.equal(f.status(), "");
}));

test("CLI exits nonzero for drift and requires explicit pinned prepare arguments", () => fixture(f => {
  const script = fileURLToPath(new URL("./preflight-snapshot-sync.mjs", import.meta.url));
  assert.throws(() => execFileSync(process.execPath, [script], { cwd: f.operator, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }), error => {
    assert.equal(error.status, 1);
    assert.equal(JSON.parse(error.stdout).state, "snapshot-sync-required");
    return true;
  });
  assert.throws(() => execFileSync(process.execPath, [script, "--prepare"], { cwd: f.operator, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }), error => {
    assert.equal(error.status, 1);
    assert.match(error.stderr, /both expected origin SHAs/);
    return true;
  });
  f.branch();
  const result = JSON.parse(execFileSync(process.execPath, [script, "--prepare", "--expect-main", f.main, "--expect-staging", f.staging], {
    cwd: f.operator, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  }));
  assert.equal(result.state, "prepared-local-only");
  assert.equal(f.status(), "M  " + SNAPSHOT + "\n");
}));
