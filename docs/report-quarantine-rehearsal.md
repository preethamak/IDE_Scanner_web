# Atomic acquisition-to-report quarantine rehearsal (inactive)

#256 independently commits fixture receipt consumption. A separate report
pointer write after that commit could burn a valid receipt if a later preview
or storage write fails. This follow-up shares its local SQLite transaction:
verify current independently signed receipt + exact artifact, integrity and
authenticated callback bytes; then verify the report projection and all its
private readback bytes before inserting receipt and quarantine rows together.

The callback body is parsed from the same digest-checked raw bytes (identity or
bounded gzip, strict UTF-8/duplicate-key/depth checks). Its actual generation,
job, complete attempt and requested provider tuple must agree with the
receipt. Exactly one native artifact identity must match the requested
registry, ID, version, platform and independently signed artifact digest.
If present, outer registry/platform declarations must match; object-form report
keys must be the canonical provider extension ID because compaction preserves
them exactly.
The existing `publicCanonicalError` gate is invoked using the exact job's
build/identity and server-owned purpose; only complete allow/review/block
reports enter this synthetic quarantine. This is intentionally stricter than
the current legacy callback shape. It never accepts a scanner claim as
independent provenance.

The current writer's `compactCloudflareBundle` produces the expected report
JSON and each preview. Readback compares exact decoded raw bytes, not a
caller-supplied hash or object key; preview payload uses the existing prepared
object contract's JSON-string serialization. Preserve both the writer's
preview content digest and the object-payload digest. The fixture's persisted
scan/storage generations are separate immutable explicit IDs, never inferred
from a URL, digest or another generation. It does not prove that these IDs
identify a real authenticated physical binding.

One BEGIN IMMEDIATE transaction includes exact current claim, replay check,
one-use ledger insert and all quarantine metadata/preview inserts. A failure
at the last preview rolls back every insert, leaving receipt available for
retry. An exact current retry of the same signed receipt, same generation and
same read-back projection acknowledges the existing quarantine identity;
different receipts, replays across jobs/generations, stale attempts and
previous standalone ledger consumption fail closed. A successful quarantine
does not change the job, report or event tables; its ID is **not a scan ID**.

All readback bytes are local synthetic fixture data and are discarded here.
This is not a real private archive write, retention policy, remote DO/D1
transaction, report-reader ACL, or production manifest integration. It does
not reconcile #258's domain-specific capture digest with the distinct native
signature digest required by the v2 manifest contract; neither may be
silently substituted for the other. Real origin/authority authentication,
cross-generation authority-wide deduplication, valid storage-generation
routing and exact quarantine readback, canonical native evidence/manifest
and ACL parity remain unverified. No path returns verified provenance,
publication or activation; #252 still blocks all fresh successful callbacks.
Never install the rehearsal SQL in a live migration directory.
