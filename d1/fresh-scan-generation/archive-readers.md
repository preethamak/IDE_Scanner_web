# Safe fresh scan generation: archive-read cutover checklist

This is a rehearsal and reader contract, not a production configuration change. Existing primary writes, scan scheduling and object-storage flags remain unchanged.

## Before any cutover

- Obtain owner approval for the scoped, private read-only metadata export and any new Cloudflare resources/payment setup. Do not export credentials, guest tokens, session hashes or report bodies to chat/logs. Use a private operator environment.
- Use existing offline generation preflight against the authorized snapshots. Require zero schema mismatch, cross-generation scan/job collisions, unresolved provider/subject ACLs, queued/running jobs, missing release membership or foreign-key failures. Resolve anomalies rather than dropping reports. Keep the complete existing databases and encrypted rollback manifest; never delete rows to create space.
- Freeze dispatch/writers during the actual migration; keep the old primary and legacy databases read-only by application routing. D1 bindings do not themselves grant read-only enforcement; operators must ensure no old binding is used by a writer. Preserve account state, subscribers, guest access, releases and attestation exactly; reconstruct each source-specific pointer only from a verified report's original bytes and artifact digest. Copy pointer+ACL metadata, not duplicate chunks.
- Create/verify fresh schema and exact fresh metadata generation with private operator approval. Use a separate staging deployment. The old primary must be bound as `ABSCISSA_PREVIOUS_SCAN_DATA` and existing archive as `ABSCISSA_LEGACY_SCAN_DATA`; these and `ABSCISSA_SCAN_DATA` must be distinct database IDs. The source-only staging boundary below is still incompatible with the deployed scanner; do **not** set `ABSCISSA_FRESH_SCAN_GENERATION=1` in any hosted configuration. Configure matching distinct `CLOUDFLARE_PREVIOUS_SCAN_DATABASE` and `CLOUDFLARE_LEGACY_SCAN_DATABASE` for publication workflows. Current primary deployment/database references intentionally remain unchanged in this PR; update them together once approval and staged verification exist. If object bodies are used, configure private read binding and separately scoped CLI `ABSCISSA_REPORT_OBJECT_BUCKET` / `CLOUDFLARE_REPORT_OBJECT_READ_TOKEN`, not public access.
- Existing inline/chunk/object reports still read through the original codec. Fresh archive markers select exactly one known historical generation and require matching scan, extension, version, artifact SHA and report-byte SHA. No fallback on damaged/missing pointers or primary-ID collision. Unpointed historical exact links need complete distinct archive bindings, current authorization and unique historical ID. Do not substitute latest releases.
- Smoke-test real staged public report pages, attested old exact links, signed-in subscriber/stranger, guest token/wrong token, evidence export and preview digest, missing/malformed pointer and unavailable archive. Compare at least 100 representative permitted public/historical cases against the original report and ACL without disclosing private data. Verify dry-run publication validation, snapshot and activation validation all read the same exact digest. Confirm current queue writes only reach fresh DB via a synthetic staging job, no actual production dispatch.
- Confirm capacity and quota headroom. Synthetic rehearsal of 10,000 distinct reports measured ~51 MB compact metadata and ~1.55 GB compressed sample estimate; these are not real billable storage or retention guarantees. Target fresh database <350 MB and existing object storage <8 GB as operational guardrails, plus daily read/write/request consumption <80% free limits. Measure actual representative Worker p95 CPU; aim <8 ms for a 10 ms free budget or defer object mode. Prepared scanner compression changes are parked until an intentional compatible release and pin; object/prepared-only writes remain off. Never silently upgrade paid plans.
- Once staged parity and full CI pass, require explicit controlled operator decisions for production binding, resource/credential and scanner-release changes. Resume gradually after verification; snapshot new-generation writes for rollback and maintain ongoing capacity observability. If parity fails, keep existing read access, freeze new writes, restore verified prior bindings/flags and reconcile fresh-only deltas before replay. Do not delete either historical database or overwrite the old manifest.

No account, database, bucket, token, flag, scanner release or production workflow is created/changed by this reader-only PR.

## Staging-only queue and callback provenance rehearsal

The existing fresh-generation flag remains off. The code now makes a declared
fresh writer an explicit provider-selection decision, not a health indicator.
It cannot downgrade to the registry binding or to Supabase on missing or
ambiguous metadata. The default non-fresh provider and omitted-field wire contract remain unchanged;
an explicit `scan_generation` field (even null) is rejected when the flag is off,
so a fresh runner cannot accidentally claim or write to a legacy endpoint.
An isolated future staging deployment would require all five distinct D1
handles (current, previous, legacy, registry and agent), exact staging origin
`https://testui.abscissa.dev`, and a private operator-assigned, canonical UUID
`ABSCISSA_SCAN_GENERATION_ID`. That UUID is an opaque immutable generation
identifier, not a credential, a D1 database ID, or a proof that the physical
bindings are distinct. Never reuse it on writer rotation. Multi-scan and both
prepared and ordinary report-object writes must remain disabled: their
fresh-generation storage and reconciliation paths are not rehearsed here. The offline metadata
preflight and operator verification of actual IDs are still necessary.

For a future paired runner protocol, authenticated canonical enqueue and claim
requests must arrive at the exact staging request origin and include exact
`scan_generation`, echoed in the success response.
A signed result/failure callback includes the same value inside its already
HMAC-verified JSON bytes, from the same staging origin, before current-job lookup. Missing, stale or
noncanonical generation values are rejected with a sanitized HTTP 409, without
looking up or updating either archive; an invalid topology returns HTTP 503
without changing providers. The callback only addresses a current claimed job
(or an existing terminal receipt); a previous-only/unknown ID returns 404
without a fake failure acknowledgment. A repeated success keeps the existing report ID only if its authenticated
callback bytes and persisted attempt exactly match the atomic completion receipt.
A different-body retry or late failure after result publication is rejected, as
is a queued or superseded attempt. Exact historical reads still use the
existing identity, digest and subscriber/guest ACL path, not this worker token.
The exact read path cannot silently obtain a similarly named scan via a different
SQL provider in fresh mode.

**Interoperability remains blocked**: the existing deployed scanner workflow
has no generation-aware enqueue/claim/callback or staging-origin-bound dispatch
contract. User/guest intake is explicitly unavailable and the main scanner
dispatch is suppressed in fresh mode. This PR does not connect the scanner,
activate this feature or prove real dispatch/throughput; a matching reviewed
scanner protocol, staging callback origin and operator approval remain
required. No configuration, migration directory, workflow, paid service,
production route or binding is modified. A UUID alone is not proof of worker attempt ownership. The additional
source-only receiver attempt fence requires the authenticated claim response's
`scan_attempt` (`attempt_count`, `runner_id`, `github_run_id`, `scanner_build`)
inside the signed callback, with exact lowercase build, positive run ID and
monotonic positive attempt count (do not reset/reuse counters in the same generation).
The attempt object has exactly four fields; the run ID is a positive safe
integer, with a canonical decimal string also accepted on claim. A fresh claim only binds an already known
scanner build. A D1 batch conditionally inserts the result if that persisted
attempt is still running; dependent chunk/preview, terminal job and receipt
writes are anchored to the newly inserted scan ID. Failure receipt and the
conditional terminal transition likewise share a transaction. Exact receipt
replay checks job/attempt/scan ID and SHA-256 of the authenticated transport
bytes; preserve the exact signed body for retries (recompressing or rebuilding
JSON need not yield identical bytes). A missing or different receipt is a
conflict, not a successful replay. Semantic rejection of a success bundle may
record a fenced failed terminal state and return 422; retrying that rejected
bundle or sending a different failure body does not acknowledge success.
Only an exact explicit failure-body receipt can replay a failed response.
Fresh callback runner-status telemetry is
not written, because the existing global runner status has no attempt fence.
The draft scanner counterpart #86 predates this attempt field and is not
compatible; another reviewed sender change and independently verified
staging protocol are required before activation. The offline SQLite transaction
adapter validates the intended SQL ordering and race rejection, not hosted D1
behavior or the end-to-end scanner release. Cutover queue drain, source/target DB
identity, old metadata
collision reconciliation, batch recovery, and credential isolation must also be
reviewed before activation. Do not use this code as authorization to run a
hosted staging canary.

Run the offline route fixture with repository dependencies:

```sh
npx vitest run lib/cloudflareFreshGenerationRoutes.test.ts lib/cloudflareFreshPrimaryBinding.test.ts
```

It executes actual authenticated enqueue, claim, signed callback, exact report,
public-intake and progress handlers against synthetic `:memory:` SQLite
fixtures using the repository migrations. Previous and legacy databases are
read-only, with independently mapped current user subjects; registry/agent
and compatibility providers are tripwires. A fixture-only synthetic attested
publication row tests exact visibility after a successful candidate callback,
not the production publication decision. Assertions check old-generation
requests, missing identity, malformed/aliased bindings, valid exact-body idempotent receipts, a fixture-only requeue and actual
new claim between pre-read and terminal batch for both obsolete result and
failure, chunk/preview nonmutation, archive ACLs, and disabled-mode wire
compatibility. This does
not exercise real D1 limits or the actual scanner's remote protocol.
