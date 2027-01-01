import { execFileSync } from "node:child_process";

const SHA = /^[0-9a-f]{40}$/;
const LATEST_STAGING_RUN = "actions/workflows/staging.yml/runs?branch=staging&per_page=1";

function verifiedSha(value) {
  return typeof value === "string" && value.length === 40 && SHA.test(value) ? value : null;
}

function commitEvidence(payload) {
  return { sha: verifiedSha(payload?.sha), tree: verifiedSha(payload?.commit?.tree?.sha) };
}

function describeCommits(trigger, main, stage) {
  // Never interpolate untrusted API output, arbitrary refs or credential
  // errors into Actions logs. Only exact canonical Git object identifiers.
  return `trigger ${trigger || "unavailable"}; main ${main.sha || "unavailable"} tree ${main.tree || "unavailable"}; staging ${stage.sha || "unavailable"} tree ${stage.tree || "unavailable"}`;
}

function readEvidence(api, endpoint, label) {
  try {
    return api(endpoint);
  } catch {
    throw new Error(`Cannot verify ${label} from GitHub. Check the workflow's GitHub API access and retry the current main workflow only after staging is verified; no deployment is authorized.`);
  }
}

function latestRunEvidence(payload) {
  // The endpoint requests precisely the newest result. Never search older
  // successes or choose between a malformed/unexpected list of results.
  if (!Array.isArray(payload?.workflow_runs) || payload.workflow_runs.length !== 1) return null;
  const run = payload.workflow_runs[0];
  if (!run || typeof run !== "object" || Array.isArray(run)) return null;
  return {
    id: typeof run.id === "number" && Number.isSafeInteger(run.id) && run.id > 0 ? run.id : null,
    sha: verifiedSha(run.head_sha),
    onStaging: run.head_branch === "staging",
    completed: run.status === "completed",
    success: run.conclusion === "success",
  };
}

// A merge or squash commit may have another SHA. Compare all tracked files.
export function requireStaging(api) {
  const stage = commitEvidence(readEvidence(api, "commits/staging", "staging commit"));
  const main = commitEvidence(readEvidence(api, "commits/main", "main commit"));
  const trigger = verifiedSha(process.env.GITHUB_SHA);
  const context = describeCommits(trigger, main, stage);
  if (!main.sha || !trigger || main.sha !== trigger || process.env.GITHUB_REF !== "refs/heads/main") {
    throw new Error(`Only the current main commit may deploy. ${context}. Use the workflow for the current main revision, not a stale run or another branch.`);
  }
  if (!stage.sha || !stage.tree || !main.tree || stage.tree !== main.tree) {
    throw new Error(`The contents of main differ from staging. Test the final changes on staging first. ${context}. Reconcile the full tracked tree into staging and verify its exact deployment before promoting; do not bypass the tree check.`);
  }
  const run = latestRunEvidence(readEvidence(api, LATEST_STAGING_RUN, "latest staging deployment"));
  if (!run || !run.id || !run.onStaging || run.sha !== stage.sha || !run.completed || !run.success) {
    const detail = run
      ? `latest run ${run.id || "unavailable"}; head ${run.sha || "unavailable"}; staging branch ${run.onStaging ? "yes" : "no"}; completed ${run.completed ? "yes" : "no"}; successful ${run.success ? "yes" : "no"}`
      : "latest run evidence unavailable";
    throw new Error(`The latest staging deployment must pass before production. ${context}; ${detail}. Inspect the latest staging workflow for the exact staging revision; wait for it to complete successfully or fix and verify staging. An older successful run is not sufficient.`);
  }
  console.log(`Verified staging run ${run.id} for tree ${stage.tree}; main ${main.sha}; staging ${stage.sha}`);
}
if (import.meta.main) {
  requireStaging(path => JSON.parse(execFileSync("gh", ["api", "repos/" + process.env.GITHUB_REPOSITORY + "/" + path], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })));
}
