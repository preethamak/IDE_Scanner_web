# Team Badge production operations

Team badges are exact-release trust assets. A badge URL is tied to one immutable
scan/report identity; a newer monitored release marks that record stale and never
rewrites the old result.

## Release checklist

1. Run `npm test`, `npx tsc --noEmit --pretty false`, `npm run lint`, and
   `npm run cf:build`.
2. Apply D1 migrations with
   `npx wrangler d1 migrations apply abscissa-registry --remote --config wrangler.jsonc`.
3. Apply linked Supabase migrations with `npx supabase@latest db push --linked`.
4. Verify both migration stores are current before deploying the Worker.
5. Check the signed-out boundaries: `/api/auth/session`, `/api/team-badges/<token>`,
   and `/api/team-badge-wall/<slug>`.
6. Confirm `/api/deep-scans/health` reports `ready` after the next worker poll.
   The health signal is a runner heartbeat, so an empty queue is healthy and does
   not need a completed scan to stay green.

## Pause and rollback

Set the Cloudflare secret `TEAM_BADGE_WALL_ENABLED` to `false` and redeploy to
pause public Trust Cards without deleting or changing any badge record. Existing
direct badge tokens can be unpublished or revoked by a workspace owner/admin; the
public cache is bounded to five minutes.

The badge and delivery migrations are additive. Do not edit an applied migration
or delete badge rows during rollback. Restore the previous Worker version only
after confirming that queued delivery rows and exact public URLs are safe. Re-enable
the wall by removing the secret or setting it to any value other than `false`.

## Delivery operations

Cloudflare queues provider-specific delivery rows for Slack, generic webhooks,
Jira Cloud, or Resend email. `delivery_key` is unique for badge refreshes and
digest periods, so retrying the protected notification cron cannot duplicate a
message. Invalid or legacy targets are rejected at send time and recorded as a
retryable failure. Delivery uses bounded exponential backoff and moves an event
to `dead_letter` after six failed attempts. A terminal failure is not retried
automatically: validate or replace the channel, then create a fresh delivery
from the original alert or release event. Health reporting counts both retryable
and terminal failures.

Weekly digests are opt-in (`weekly_digest=true`) and follow each workspace’s UTC
weekday/hour preferences. They are only generated for enabled channels and are
recorded in the workspace digest history.

Deep Scan runner heartbeats are written when the worker claims the queue, even
when no job is available. A stale heartbeat means the worker schedule or runner
credentials need attention; it does not reject new signed-in requests, which
remain queued for the next successful poll.

## Privacy boundary

Public badge and Trust Card responses contain only published release facts,
sanitized score fields, exact report links, and the explicitly requested team slug.
They do not contain members, watchlists, audit entries, scan jobs, internal IDs,
artifact hashes, or private notes. Keep this projection narrow when adding fields.

## Provider-aware badge identity: future migration contract (not active)

Do not enable Open VSX badge creation or broaden provider-specific watch writes
until the exact release acquisition, scan reuse, and badge identity contract
below is implemented and verified. This section is a design and test gate, not
permission to run migrations, backfill live records, or change a deployment.

### Current boundaries

- `d1/migrations/0008_team_badges.sql`,
  `d1/migrations-registry/0008_team_badges.sql`, and
  `supabase/migrations/20260915160000_team_badges.sql` store no badge registry.
  Each uses a unique team and badge key; `lib/teamBadges.ts` builds that key as
  lower-case extension ID and version. Distinct provider releases can collide.
- `app/api/teams/[id]/badges/route.ts` accepts ID/version and currently queues
  or reuses scans without binding the requested registry. Its workspace
  observation map is also keyed only by ID; the Supabase watch query omits
  registry. A badge's scan ID link alone does not justify guessing provider
  from current catalog metadata.
- `lib/cloudflareBadgeHealth.ts` already resolves upstream versions by
  registry and ID, but selects badge rows by team and extension ID only for
  stale writes. An Open VSX release can therefore affect a Marketplace badge,
  or vice versa. Its release-alert dedupe keys include registry, but a legacy
  release event without registry can still match either provider.
- `lib/deepScan.ts` and `lib/cloudflareDeepScan.ts` still deduplicate active
  single scans on ID/version/profile; the latter calls its provider-capable
  `reusableCloudflareScanId` without registry for an interactive request.
  Supabase's extension/version catalog upserts also collapse provider identity.
  These are acquisition prerequisites, not something a badge migration fixes.
- The candidate manifest identity gate (#218) and offline watch scheduler
  rehearsal (#220) do not enable these paths. The latter explicitly excludes
  badges, reports, and notification delivery; its provider-aware scheduler
  key is useful but not a badge migration.

### Staged prerequisites and contract

1. First bind acquisition and scan claims to the explicit normalized registry,
   canonical extension ID, exact version, and target platform/variant. Verify
   the callback against that claim including the artifact SHA-256, and reuse
   only a matching authorized exact artifact and supported scanner build.
   An unresolved provider, missing platform, or conflicting identity blocks
   reuse. Do not resolve provider from a shared ID or latest catalog row.
2. Plan additive schema changes for both D1 migration sets and Supabase.
   Keep the existing immutable badge ID, token, team, scan IDs, visibility,
   revoked state, timestamps, and digest. New identity fields must remain
   nullable for legacy rows until proven. Rehearse the unique-key transition
   on synthetic fixtures first: known exact-release keys include registry,
   canonical ID, version, platform/variant, and artifact digest. Pending work
   needs an explicit provider/variant and claimed job identity, not an invented
   digest. Verify that concurrent issuance cannot overwrite another artifact.
   Do not reuse or reactivate a legacy token for newly proven evidence.
3. Backfill only from the stored, exact scan/report identity and verified
   acquisition provenance; all required fields must agree with the badge
   reference and digest. Missing, mismatched, conflicting, or unverified
   provenance stays unresolved. Do not guess the registry from a watch, an
   extension catalog row, a publisher name, or a version match. Report
   aggregate counts and blockers without printing tokens/private evidence.
4. Once identity parity is proven, change badge create, list, and pending
   reconciliation in `app/api/teams/[id]/badges/route.ts`,
   `lib/teamBadges.ts`, and `lib/teamBadgePresentation.ts`. Group insights
   and observed releases by compatible provider identity. An unresolved
   badge must not claim current freshness from an unrelated watch. A historical
   badge still links its own original report; a watch observation never
   rewrites its decision or artifact identity.
5. Reconcile only positively matched provider badges using an indexed,
   bounded query; keep per-provider upstream budgets and do not inflate full
   report payloads per badge. Use conditional writes protected against
   concurrent badge/workspace mutations or derive freshness without writes.
   Legacy unbound events must not suppress or certify the other provider's
   release. Preserve team membership, RLS, owner/admin revocation, public
   token projection and notification deduplication.

### Acceptance and rollback gates

Before activation, test real route and reconciliation entry points against local
D1/SQLite and Supabase-compatible fixtures; then repeat the isolated staging
parity checks. Include at least:

- The same ID/version on both providers with different digests, different
  target platforms, and different upstream latest versions; no shared badge,
  reused scan, wrong stale write or cross-provider insight.
- A missing/invalid/conflicting legacy identity, corrupted or mismatched report,
  no report, incomplete scan, unknown platform, or mismatched job; no guessed
  provider, fabricated freshness, or wrong ready badge.
- Existing public and private tokens, revoked rows and authorized/nonmember
  read/write boundaries, including signed-out exact-report URLs; no new
  disclosure or visibility changes.
- Duplicate delivery and concurrent issuance, pending completion, user
  revocation, and workspace change during reconcile; preserve the winning
  state and prevent replay of release notifications.
- Explain plans and measured query/read/write counts at representative watch
  scale; reconcile within approved storage, CPU, and quota reserves.
  Use measured results, not a successful provider lookup as evidence of
  completed report coverage.

A migration requires separate operator approval, verified storage identity,
and an isolated fixture with exact ACL/token/digest/revocation parity before
any live writes. Keep pre-migration data and rollback routes readable. Pause
the new creator/reconciler before rollback; preserve additive columns and
new rows for review, and restore a previous release only when it cannot
misinterpret new provider keys, disclose private evidence, replay queued
deliveries, or reactivate revoked badges. If old code cannot safely read both
schemas, retain the read-compatible version with new issuance disabled.
Never delete/rekey old tokens or reconstruct missing evidence to force parity.
