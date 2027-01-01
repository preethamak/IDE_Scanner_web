# Fresh-generation scheduled dispatch fence (inactive source only)

The fresh scan receiver is not a deployed scanner protocol. The old
pinned `IDE_Scanner` workflow still targets its existing endpoint, and the
scanner draft is not a release, pin or dispatch authorization.

At staging base `2d5933f44e881136bc0c75bcbd3d385fec375c88`, the ordinary
web dispatch through `dispatchCloudflareDeepScan` already returned false
on a fresh-generation request. Its compatibility-provider branch in
`dispatchDeepScan` was unreachable in fresh mode because
`cloudflarePrivateAvailable` treats a requested fresh topology as
authoritative, even when misconfigured.

Cloudflare's five-minute scheduled handler, however, uses the Worker env
directly (not Next's private DB binding resolver). Its separate ordinary
`dispatchQueuedCloudflareScan` reserved a job and launched the pinned
legacy scanner; multi-scan recovery/admission could also reach
`dispatchAttempt`. Fresh mode now blocks scan recovery and dispatch before
any scan query, recovery or reservation, including if a current binding is
missing and a caller supplies the legacy registry fallback. Standalone
ordinary cron, batch admission, batch recovery and batch dispatch entry
points have the same early guard. The entire Worker scheduled handler also
returns before selecting any binding on a fresh request, including daily
maintenance. The Next batch-admission adapter forwards
the mode. Worker env has precedence over the process fallback, matching
the existing runtime flag resolution. The only opt-in value is the exact
string `"1"`; disabled mode remains the legacy protocol.

The actual Worker scheduled handler is now exported in
`lib/cloudflareWorkerSchedule.ts` and directly assigned as its
`scheduled` handler. The offline test runs that handler with real
in-memory SQLite migration fixtures and a mocked network. It tests current,
previous, legacy and registry isolation (including missing-current
fallback), invalid simultaneous multi-scan flag, exact legacy dispatch
body, and direct scan-maintenance entry points. Notification delivery,
scheduled posts, admin health, analytics retention and badge reconciliation
are all quarantined in fresh mode, with no binding selection, service calls
or external sends. Their physical binding ownership and destinations have
not been independently rehearsed/authorized. In disabled legacy mode those
services retain their existing invocation order, bindings and error handling;
their side effects are mocked in the fixture. Restoring any scheduled service
in a fresh generation requires a separate authorized ownership/routing review.

```sh
npx vitest run lib/cloudflareWorkerSchedule.test.ts lib/cloudflareScheduledScan.test.ts lib/multiScan/dispatch.test.ts lib/multiScan/recovery.test.ts lib/multiScan/coordinator.test.ts
```

No workflow, runtime flag, configuration, secret, binding, production pin,
or hosted resource is changed. External workflow scripts or the scanner
repository's own scheduled workflow are not stopped by this web code.
An approved, generation-aware and attempt-aware scanner, isolated dispatch
credentials, exact artifact/provider provenance, physical DB identity,
queue drain, and operator-approved hosted rehearsal remain activation gates.


## Ten-job admission and terminal rehearsal (SQLite only)

The actual route fixture now queues ten distinct synthetic extension IDs, checks
the returned identities and exact duplicate admission **before any claims**, then
claims by explicit job ID and runner attempt. Eight synthetic successful reports
and two intentionally failed jobs are settled; exact callback retries must not
write any second result, and the wrong runner attempt must not mutate current
storage. There is no attested membership or publication. The fixture forbids all
network calls, compatibility-provider fallback and old scanner dispatch, and
checks both historical databases remain unchanged and read-only.

Previously fresh admission used sequential inserts and could persist five rows
before a sixth-insert failure. Fresh-only admission now validates the entire
plan against a single compact local registry catalog snapshot, without per-job
report hydration (catalog-only IDs can be admitted); absent or case-ambiguous
listed IDs stop the batch. The fixture includes ten such IDs without reports.
It refuses case-equivalent duplicate input,
ambiguous active jobs and conflicting build/purpose/platform without rebinding,
and writes creation events and jobs in the same D1 batch transaction. An explicit
in-batch constraint guard on the existing NOT NULL job ID aborts and rolls back
the transaction if a previously observed active identity changes or a competitor
appears before insertion. The actual SQLite fixture forces a sixth-insert
failure and two races (competing enqueue and settled dedup target), checking no
partial writes. Legacy admission is unchanged.

The guard prevents concurrent active duplicates within this new fresh route;
it is not protection against direct/legacy writers bypassing the isolated
protocol, which must be disabled before activation. Provider identity is not yet
persisted in the job, and no source provenance is certified. A hosted dispatcher
MUST stop on any uncertain admission or receipt, inspect exact durable identities,
and reconcile before retry. A failed HTTP response is not proof of rollback when
the network outcome is uncertain. Blind replay after terminal completion can
create a second job; the duplicate case only covers already-active exact jobs.

This is not a hosted measurement, global admission quota,
authorization to set the fresh flag, or evidence of acquired provider bytes.
Before an operator approves any real run, verify the current/previous/legacy,
registry and agent physical identities (not just handle inequality), isolated
runner and callback credentials, no old scanner/production dispatch path, exact
released scanner identity with provider-bound acquisition, and a reconciled
empty pilot queue. Admit only the approved cohort, cap attempted jobs to ten
across retries, and stop on storage, stale attempt, unsupported identity, or
unconfirmed terminal receipt. Disable the isolated dispatch and leave the
previous/legacy read-only; preserve unsettled rows for reconciliation rather
than auto-delete or repointing production. No remote operation is supplied
or authorized by this test.
