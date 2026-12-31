# Offline provider-aware badge provenance consistency rehearsal

This follows [the badge schema rehearsal](team-badge-identity-rehearsal.md)
and [the inactive operations contract](team-badge-operations.md). It is an
offline consistency exercise, not an issuer, a proof verifier or a migration.

Run with the repository's Node 22 dependencies:

    npx vitest run scripts/team-badge-provenance-rehearsal.test.mjs

No application, route, migration or workflow imports the new module. The tests
use synthetic objects and in-memory SQLite against the actual existing D1
badge and private schemas from both migration directories plus the inert
sidecar schema. No live databases, provider lookups, tokens or user data are
used.

## What is missing today

Both existing D1 job tables store the extension ID/version, target platform,
claimed runner/build and attempt count, but no provider-bound acquisition
claim. The current claim response in
app/api/internal/scan-jobs/claim/route.ts does not carry registry. The current
D1 result writer in lib/cloudflareDeepScan.ts persists a report linked to a job
and compares extension/version, but accepts identity fields falling back
from the detail to the job. A current report/sidecar's existence, provider
name, matching version or digest is not independent acquisition proof.

The Supabase callback path in app/api/internal/scan-results/route.ts
authenticates the callback and records the encoded request body hash in
begin_scan_callback. That hash is not a digest of the conserved stored
report JSON. Neither it nor the D1 callback's general HMAC proves an exact
requested registry and platform. Do not promote those receipts into this new
contract by renaming fields, guessing a provider from catalog/watch state, or
rehashing the saved report and claiming it is the original receipt.

## Fixture input and agreement checks

The pure function rehearseBadgeProvenance accepts a prospective, separate
trusted adapter's **evidence projections**. Current storage does not contain
all of them. A real adapter does not exist, and nothing in this rehearsal
authenticates these inputs.

| Projection | Required agreement |
| --- | --- |
| supportedScannerBuilds | Independently authorized scanner commit allowlist, not chosen by the callback sender. |
| job | Durable job ID, complete status, explicit canonical registry/ID/version/platform, expected scanner build, positive attempt and GitHub run number, runner identity. The added registry is a hypothetical future claim assertion, never inferred from a report. |
| acquisition | Separate receipt ID; original exact acquired provider/ID/release/platform/SHA-256; same job, attempt, runner, run and build; inputs from verified registry resolution, archive identity and integrity checks. The actual artifact bytes and those checks remain upstream acceptance prerequisites, not operations performed here. |
| callback | Separate accepted receipt naming that acquisition, exact claim attempt and release/artifact identity, persisted scan ID and SHA-256 of the exact stored inline report JSON bytes after any compaction. This requires a later trusted receipt written atomically with the committed report; it is not the encoded callback body hash. |
| report | Actual D1-shaped immutable scan row with scan/job IDs, original release and digest, plus inline report text. The text is bounded to 50 MiB, hashed against the independent callback receipt, parsed as one detailed extension, then checked for explicit matching native artifact identity and scanner build. Nested and top-level contradictions are rejected. |
| badge and binding | Original exact-release badge's stored scan/job/version/digest and immutable candidate sidecar IDs + provider/ID/version/platform/digest. A revoked status or non-null/missing revocation timestamp, pending, mutable latest, missing or mismatched legacy candidate remains unresolved; the original record and access are untouched. |

Use existing normalized registry, concrete version, target-platform, artifact
identity and baseline eligibility helpers. The sidecar's 64-character version
and 256-character ID limits remain in effect. A target platform must be
explicit canonical lower-case shape, never a default-empty platform or
placeholder; syntactic shape alone does not prove the provider supports it.
The upstream registry resolution must still establish that platform and its
byte provenance. ASCII IDs and artifact digest spelling compare canonically; Unicode case-fold lookalikes and explicitly supplied malformed identity fields fail closed.
Version case is preserved, and the sidecar must use its canonical spelling.

A complete report requires the supported schema 2.3, matching build,
explicit original-registry acquisition attestation, no malformed or contradictory
supplied inventory/integrity/signature metadata, completed analyzers, full
executable and overall file coverage, and a nonempty dossier. The explicit
public outcome must be one of the existing public outcome vocabulary with a
matching allow/review/block decision (no legacy fallback or incomplete). This
is consistency of evidence, not approval or current analysis freshness;
review/block can be complete.

The returned fields are deliberately limited to a fixed consistency result and
reason, with provenanceVerified, currentTrustVerified and activationAuthorized
always false. No sensitive identifiers, token, raw report or digest is returned.
Even when every synthetic receipt field agrees, that is not cryptographic
proof, authorization, current trust or permission to use a legacy token. This
module must never take browser/HTTP assertions as trusted inputs. The future
reader must independently verify the acquisition and callback receipts, exact
stored bytes, allowed build, authorized access and claim ownership, current
policy, and concurrent mutation protection.

The SQLite test deliberately first reads a structurally valid candidate and
the real existing job: it is unresolved for lack of a provider-bound job.
Only a hypothetical synthetic adapter projection of that missing assertion
can produce consistency, and it remains non-activating. A cross-provider
sidecar stays unresolved. Original token, visibility, badge/report/job
and sidecar rows are compared before and after; there are no transition SQL
writes in the evaluator.

## Explicit non-goals

No backfill, token issuance, candidate insertion or update, current-state
write, provider-specific watch changes, migration or storage cutover. No
network/remote provider evidence, cryptographic signature verification, live
ACL, Supabase projection, archived/chunked/object-pointer dereference, or
generation routing is performed. A later verified storage adapter must bind
the recovered bytes to the correct report/generation and authenticated
receipt; unresolved pointers are not inline reports. Real provider acquisition
and callback binding, tested ACL/token/revocation parity on both storage
systems, conditional issuance and reconciliation, measured capacity and
separate operator review remain required before activation.
