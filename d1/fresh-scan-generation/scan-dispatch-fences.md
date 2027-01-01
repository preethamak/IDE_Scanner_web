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
