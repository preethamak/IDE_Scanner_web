# Receipt consumption and digest readback (inactive)
 
The #253 signature rehearsal proves agreement with an independently loaded
authority and expectation, not actual acquisition provenance. This follow-up
rehearses one-use persistence and exact byte digest readback in **local SQLite**.
It opens no route, binding, storage, or network access. #252 still hard-blocks
all successful fresh callbacks.

The synthetic adapter supplies an explicit immutable generation and an
immutable claim record for the exact running job/provider/attempt. A claim
timestamp is per attempt: existing `app_scan_jobs.started_at` is preserved
across retries and must not be substituted for it. The exact claim view also
rejects already-published reports, missing sidecars, stale or terminal jobs,
and a parent rewind behind a newer recorded attempt. Every future claim must
persist its claim snapshot atomically; this fixture does not wire that producer.

Before an acquisition receipt can be consumed, the offline function reruns
the #253 verifier with current trusted configuration/expectation and time.
It checks actual bytes of the fixture archive (size and SHA-256), registry
integrity record (the signed integrity SHA-256), and already authenticated raw
callback (the signed callback SHA-256). Its deliberately small fixture byte
limits are not production limits. Digest equality is **not** proof of the
origin or authorization of those bytes, or a verification of their contents.
A future independent adapter must acquire the exact bytes through verified
provider and quarantine channels and verify integrity semantics.

Foreign-key enforcement must be enabled. A single BEGIN IMMEDIATE transaction checks the persistent exact claim and
inserts an append-only consumption tombstone. The SQL constraints and guards
reject receipt-ID or envelope-digest reuse, a second receipt for the same
generation/job/attempt, rebind through UPDATE/REPLACE, and deletion that would
erase replay protection. A failing write rolls back; the app job, report,
sidecar and event tables are unchanged. A consumed fixture still explicitly
returns `provenanceVerified:false, activationAuthorized:false`.

No artifact or report payload is persisted by this fixture. It does not
implement cross-generation authority-wide evidence uniqueness, production
retention, actual quarantine object write/readback, authority lifecycle or
authentication, report/preview binding, D1 transactional adapter, or an atomic
publication step. Those require separate reviewed integration, ACL/hosted proof
and operator authorization; do not install this SQL in a migration directory.
