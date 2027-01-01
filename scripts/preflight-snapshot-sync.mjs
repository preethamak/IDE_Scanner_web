import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const SNAPSHOT = "public/registry-snapshot.json";
const REFS = ["refs/heads/main", "refs/heads/staging"];
const SHA = /^[0-9a-f]{40}$/;
const MAX_PRIOR_COMMITS = 128;

function requireSha(value) {
  if (typeof value !== "string" || value.length !== 40 || !SHA.test(value)) {
    throw new Error("Expected a complete SHA-1 Git object identifier.");
  }
  return value;
}

function makeGit(cwd) {
  return (...args) => {
    try {
      return execFileSync("git", args, {
        cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
        timeout: 60_000, maxBuffer: 4 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_NO_REPLACE_OBJECTS: "1" },
      });
    } catch {
      throw new Error("Git could not complete " + args[0] + ". Verify the repository and origin access; no promotion is authorized.");
    }
  };
}

function remoteHeads(git) {
  const rows = git("ls-remote", "--refs", "origin", ...REFS).trimEnd().split("\n");
  const map = new Map();
  for (const row of rows) {
    const parts = row.split("\t");
    const [sha, ref] = parts;
    if (parts.length !== 2 || !REFS.includes(ref) || map.has(ref)) {
      throw new Error("Unable to read an unambiguous origin main/staging pair.");
    }
    map.set(ref, requireSha(sha));
  }
  if (map.size !== 2) throw new Error("Both origin main and staging are required.");
  return { main: map.get(REFS[0]), staging: map.get(REFS[1]) };
}

function assertSameHeads(expected, actual) {
  if (expected.main !== actual.main || expected.staging !== actual.staging) {
    throw new Error("Origin main or staging advanced. Discard any draft snapshot change after review and restart from fresh tips.");
  }
}

function snapshotBlob(git, commit) {
  const row = git("ls-tree", "-z", requireSha(commit), "--", SNAPSHOT);
  const match = /^100644 blob ([0-9a-f]{40})\tpublic\/registry-snapshot\.json\0$/.exec(row);
  if (!match || match[0].length !== row.length) {
    throw new Error("Expected a tracked, regular registry snapshot on every inspected revision.");
  }
  return match[1];
}

function classify(git, heads) {
  const bases = git("merge-base", "--all", heads.main, heads.staging).trim().split("\n");
  if (bases.length !== 1) throw new Error("A unique merge base is required; reconcile history manually.");
  const base = requireSha(bases[0]);
  const paths = git("diff", "--name-only", "-z", "--no-renames", base, heads.main).split("\0").filter(Boolean);
  if (paths.some(path => path !== SNAPSHOT)) {
    return { ...heads, base, state: "blocked-main-code-drift" };
  }
  const mainBlob = snapshotBlob(git, heads.main);
  const stagingBlob = snapshotBlob(git, heads.staging);
  const evidence = { ...heads, base, mainBlob, stagingBlob };
  if (mainBlob === stagingBlob) return { ...evidence, state: "snapshot-aligned" };

  // Staging may already contain a prior main mirror (#257-style sync)
  // without sharing that later commit as an ancestor. Do not overwrite
  // an independently generated/edited staging snapshot.
  const prior = git("rev-list", "--first-parent", "--max-count=" + (MAX_PRIOR_COMMITS + 1), base + ".." + heads.main)
    .trim().split("\n").filter(Boolean);
  if (prior.length > MAX_PRIOR_COMMITS) return { ...evidence, state: "blocked-history-limit" };
  const previousMain = [base, ...prior];
  if (!previousMain.some(sha => snapshotBlob(git, sha) === stagingBlob)) {
    return { ...evidence, state: "blocked-independent-staging-snapshot" };
  }
  return { ...evidence, state: "snapshot-sync-required" };
}

/**
 * Inspect exact origin tips. By default no index/worktree or ref is changed.
 * --prepare only stages the mirror into a clean, isolated local branch.
 * Never commits, pushes, dispatches, or touches the production gate.
 */
export function preflightSnapshot({ cwd = process.cwd(), expected, prepare = false } = {}, git = makeGit(cwd)) {
  if (git("rev-parse", "--show-prefix").trim() !== "") throw new Error("Run from the checkout root.");
  if (git("rev-parse", "--is-shallow-repository").trim() !== "false") {
    throw new Error("A complete Git history is required; use a full isolated checkout.");
  }
  if (expected) {
    requireSha(expected.main);
    requireSha(expected.staging);
  }
  if (prepare && !expected) throw new Error("Preparing a sync requires both expected origin SHAs.");
  const heads = remoteHeads(git);
  if (expected) assertSameHeads(expected, heads);
  // Fetch exact commit objects without updating tracking branches/FETCH_HEAD.
  git("fetch", "--no-tags", "--no-write-fetch-head", "--refmap=", "--recurse-submodules=no", "--no-auto-maintenance", "origin", heads.main, heads.staging);
  const result = classify(git, heads);
  assertSameHeads(heads, remoteHeads(git));
  if (!prepare) return result;
  if (result.state !== "snapshot-sync-required") {
    throw new Error("Cannot prepare a snapshot change in state " + result.state + ".");
  }
  const branch = git("symbolic-ref", "--quiet", "HEAD").trim();
  if (!/^refs\/heads\/snapshot-sync\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(branch) ||
      git("rev-parse", "HEAD").trim() !== heads.staging ||
      git("status", "--porcelain=v1", "--untracked-files=all") !== "" ||
      git("ls-files", "-v", "-z").split("\0").filter(Boolean).some(row => !row.startsWith("H "))) {
    throw new Error("Use a clean snapshot-sync/<name> branch created at the exact origin staging SHA.");
  }
  // A refresh that happened during the local safety checks must also block.
  assertSameHeads(heads, remoteHeads(git));
  git("restore", "--source=" + heads.main, "--staged", "--worktree", "--", SNAPSHOT);
  const staged = git("diff", "--cached", "--name-only", "-z", "--no-renames");
  const blob = git("rev-parse", ":" + SNAPSHOT).trim();
  if (staged !== SNAPSHOT + "\0" || blob !== result.mainBlob ||
      git("diff", "--name-only", "-z") !== "") {
    throw new Error("Unexpected local changes. Do not commit; inspect the isolated branch.");
  }
  assertSameHeads(heads, remoteHeads(git));
  return { ...result, state: "prepared-local-only" };
}

function parseArgs(args) {
  const options = {};
  let main, staging;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--expect-main" && main === undefined) main = requireSha(args[++i]);
    else if (args[i] === "--expect-staging" && staging === undefined) staging = requireSha(args[++i]);
    else if (args[i] === "--prepare" && !options.prepare) options.prepare = true;
    else throw new Error("Usage: node scripts/preflight-snapshot-sync.mjs [--expect-main SHA --expect-staging SHA] [--prepare]");
  }
  if ((main === undefined) !== (staging === undefined)) throw new Error("Supply both expected origin SHAs.");
  if (main) options.expected = { main, staging };
  return options;
}

// Use a standard URL entry check rather than import.meta.main, which was
// introduced late in Node 22. The repo pins the Node 22 release line.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = preflightSnapshot(parseArgs(process.argv.slice(2)));
    console.log(JSON.stringify(result, null, 2));
    if (result.state !== "snapshot-aligned" && result.state !== "prepared-local-only") process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
