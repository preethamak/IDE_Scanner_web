# Provider-qualified publication manifest v2: offline acceptance rehearsal

The live publication format and both activators still use the v1 manifest and
its lower-case extension ID + version uniqueness boundary. Do not change that
meaning implicitly: it cannot safely express matching IDs on different
registries or platform variants. This v2 contract is deliberately not wired
into any builder, activator, reader, scheduler, database or workflow.

Run with the repository's Node 22 dependencies:

    npx vitest run scripts/publication-manifest-v2-rehearsal.test.mjs

## Separate envelope and counts

The pure function validatePublicationManifestV2 takes a prospective manifest
object with numeric schema_version equal to 2, an array named members and
expected_counts. It must not contain extensions, the array name used by the
existing v1 activators. A manifest which passes this new rehearsal therefore
does not satisfy the existing v1 extraction and validation. No v1 source
files, database keys or activation checks change.

Declare all of the following integer counts. The validator calculates and
compares them; it does not return a partial count for mismatched evidence.

| Count | Exact definition |
| --- | --- |
| artifact_variants | Each unique provider + canonical extension ID + exact version + target platform; one immutable SHA-256 per slot. |
| provider_releases | Unique provider + canonical extension ID + exact version, ignoring platform. |
| provider_extensions | Unique provider + canonical extension ID, ignoring version and platform. |
| canonical_extension_ids | Unique canonical lower-case bare extension ID, ignoring provider, version and platform; conservative cross-marketplace product coverage count, not proof two same-name listings are equivalent. |

The 10,000 distinct-ID candidate target is evaluated against the last count,
not report count, catalog discovery or provider-qualified listings. For
example 5,000 matching IDs in both marketplaces yield 10,000 provider
listings but only 5,000 bare IDs; 5,000 IDs with two platforms also yield only
5,000 unique IDs. Neither represents 10,000 distinct extensions.

The v2 rehearsal retains the existing bound of 10,000 members per manifest.
A candidate with variants may meet that bound before meeting the distinct-ID
target. Growing a cohort beyond that bound (or aggregating multiple cohorts)
requires a separately designed and measured storage/query/activation plan
with global deduplication; never add counts from overlapping manifests.

## Member and evidence identity

Each member includes:

- explicit canonical registry (vs-marketplace or openvsx), bounded ASCII
  lower-case extension_id, concrete exact version (case preserved), explicit
  canonical lower-case target_platform and canonical lower-case artifact_hash
  (SHA-256 of the acquired package bytes);
- unique scan_id, unique acquisition_evidence_id, report_payload_sha256
  (the independent digest of the immutable stored report bytes), and a v1
  publication decision (allow, review, block).

The shared v1 core member check is reused only on one member at a time. The
v1 cohort uniqueness rule would wrongly merge or reject cross-provider/platform
variants. V2 uses tuple keys and separately rejects:

- the same provider/ID/version/platform/digest twice, even with a new scan;
- the same provider/ID/version/platform with a different digest (a conflicting
  replacement artifact in one prospective snapshot, not a second variant);
- reuse of one scan or acquisition evidence ID for a different member.

The same bytes may occur in different provider/platform slots only with
distinct exact acquisition and scan identities. An explicit platform is
required; missing/default-empty/unknown does not infer universal. The reused
platform parser and release grammar establish shape, not real platform
support or release resolution.

The function takes a **second, independently hydrated evidence object**
with acquisitions and reports arrays. Examples in the tests are synthetic,
not known provider receipts. Both arrays must contain exactly one distinct
record per member; no missing, extra, partial or reused projection can yield
a successful count.

- acquisitions uses the existing exact-byte observation shape from
  observeLatestArtifact: schema version 1, verification_method
  exact-registry-download-sha256, explicit registry/ID/version/platform,
  artifact_sha256, artifact_bytes (positive and bounded as in the current
  observer), registry_integrity_sha256, source_evidence_id, observed_at
  and artifact_verified_at (canonical UTC, ordered), and an explicit latest
  classification. The source evidence ID must uniquely bind one exact
  variant, not a shared catalog response. The current observer returns
  latest true; future trusted exact historical acquisition may explicitly
  identify it as false. Neither classification or timestamp asserts
  current freshness. Source IDs must be independently verified, not
  invented from a manifest or legacy scan.
- reports is a compact identity projection independently obtained by
  exact immutable scan-ID lookup and the existing canonical and row
  validators, not a latest report lookup. It contains scan_id,
  extension_id/version/artifact_sha256 from the persisted row,
  artifact_identity (native registry, ID/version, target_platform,
  sha256, original_registry_artifact attestation and the full nonempty
  native signature/integrity record), exact decision,
  complete analysis_status, numeric 100 coverage_percent, explicit
  canonical_validation_passed, report_payload_sha256 from verified stored
  bytes, and registry_integrity_sha256 from the canonical native integrity
  record. Outer registry/platform, if supplied, may not contradict native
  identity. ASCII ID and SHA spelling can be normalized from native row
  evidence; unknown provider/platform or missing native identity cannot.
  Registry integrity digest must match the independently observed record,
  not simply the artifact bytes. Recompute the native signature record with
  the existing canonicalEvidenceDigest helper; reject missing/changed/malformed
  metadata or a conflicting/missing native package actual SHA-256. A copied
  digest field alone cannot establish matching registry integrity.
  No entire report payload is loaded by this offline validator; a real
  trusted adapter must verify bytes, native integrity and full existing
  canonical, policy, ruleset, build, accuracy, completeness and row checks
  before constructing each compact projection.

A matching projection is **not** independent cryptographic proof. The
function does not verify where the evidence originated, sign it, fetch
registry bytes, resolve platform support, read reports from storage, enforce
claim fencing, or authorize a publication. Future acquisition/claim/callback
fencing and report readback must supply authenticated, exact evidence.
Legacy rows lacking provider/platform assertions remain unresolved; there is
no guess from a publisher name, catalog, watchlist, latest scan, platform
default or byte hash.

## Scope and rollout boundary

The successful return contains candidate counts and candidate_distinct_id_target_met
only, alongside provenance_verified, publication_verified,
current_freshness_verified and activation_authorized all fixed false.

These are consistency counts from supplied evidence, never actual production
scan counts. The tests exercise 10,000 distinct IDs and 10,000 variants of
fewer IDs using synthetic data. They also invoke the current byte-observer
on synthetic bytes; that is not a hosted run or provider attestation.

No network, hosted mutation, schema/writer migration, storage cutover,
backfill, publication, scanner dispatch, reader change or production
activation is performed. The future v2 migration still requires:
provider-aware acquisition and report/job identity (including attempt
fencing), exact reader and ACL parity, provider-qualified membership
constraints and concurrency/rollback, actual read/write/storage/CPU evidence,
complete canonical and accuracy gates, separate operator approval and a
tested isolated staging deployment before any production promotion.
