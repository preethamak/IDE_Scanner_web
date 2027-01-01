# Registry mirror preflight before staging promotion

The scheduled catalog refresh imports the active registry publication and commits
`public/registry-snapshot.json` to main. That can change the tracked tree while
staging is being tested. A successful deployment of an earlier snapshot does not
authorize production. The existing `scripts/require-staging.mjs` full-tree gate
still requires current main and the latest successful exact staging deployment.

## Inspect before preparing a promotion

Use the project-pinned Node 22 release line. In a full checkout of the correct
repository (verify `origin`), run from the repository root:

```sh
node scripts/preflight-snapshot-sync.mjs
```

The command reads both exact origin tips, fetches only their Git objects without
updating tracking refs or FETCH_HEAD, and compares main to the unique merge
base. It re-reads both origin tips before returning. It prints pinned main,
staging, merge base and (when relevant) snapshot blob IDs. A nonzero exit code
means the mirror is not aligned or the evidence is unavailable.

- `snapshot-aligned`: no main-only non-snapshot tree changes, and both tips
  contain the same mirror blob. This is **not** staging deployment evidence.
- `snapshot-sync-required`: only the generated mirror changed on main, and the
  staging mirror is an exact previous main/merge-base blob. A mirror-only
  staging PR can be prepared.
- `blocked-main-code-drift`: reconcile tracked non-mirror changes with ordinary
  review, not this helper.
- `blocked-independent-staging-snapshot` or `blocked-history-limit`: do not
  overwrite the staging mirror; investigate and reconcile the history manually.

Missing refs, unexpected modes (such as a symlink), ambiguous ancestry,
unavailable Git evidence or moved tips fail closed.

## Prepare only an isolated local mirror-sync branch

After reviewing the output, use its **full** SHAs. Create a new branch at that
exact staging revision; never run this on main, staging, or a dirty checkout.

```sh
MAIN_SHA='paste-full-main-sha'
STAGING_SHA='paste-full-staging-sha'
git switch --create snapshot-sync/reviewed-mirror "$STAGING_SHA"
node scripts/preflight-snapshot-sync.mjs --expect-main "$MAIN_SHA" \
  --expect-staging "$STAGING_SHA" --prepare
git diff --cached --stat
git diff --cached --name-only
```

The helper requires the clean isolated branch to have the exact expected staging
HEAD, rejects hidden assume-unchanged or skip-worktree index flags anywhere,
checks for moved origin tips again, stages only the pinned main snapshot,
verifies its exact Git blob and the single changed path, then re-reads the origin
tips. It never commits, pushes, creates a PR, dispatches a workflow, or changes
either branch remotely. A successful preparation is only a local draft. Review
the one-file diff, re-run the inspect command with the same expected pair to
detect movement, then submit an ordinary reviewed PR into staging if the pair is
still current.

If either tip moves during preparation or review, stop. A failed preparation may
leave the intended snapshot staged locally; inspect and discard that draft on the
isolated branch before recreating it against fresh tips. Do not push stale
evidence, reset a shared branch, or sync in a loop.

## Before promotion

After the mirror PR merges, confirm the exact new staging head passes its normal
deployment workflow, and run the read-only preflight again. Recheck the pinned
pair immediately before the normal staging-to-main promotion. A subsequent
catalog refresh or staging push can still race this check: no local preflight is
an inter-workflow lock. If that happens, the production workflow must reject
stale or non-identical trees. Reconcile and retest instead of bypassing it.
This helper does not change publication sources, permissions, deployments,
storage, or scan freshness gates.
