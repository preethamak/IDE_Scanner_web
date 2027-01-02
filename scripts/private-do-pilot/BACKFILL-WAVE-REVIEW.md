# Bounded reviewed backfill wave (offline only)

This closes the planning gap between the existing sealed 10+90 pilot budget
review and separately pinned candidate manifest. It does **not** run the
queue script, invoke any Worker or provider, apply a migration, create a
binding, or authorize publication. No current hosted evidence is supplied in
this repository, so the real next wave is **zero**.

## Inputs and result

Call `planDistinctBackfillWave({pilotEvidence, observation, now,
manifestContent, manifestSha256, scannerBuild, inventory})` from
`pilot-backfill-wave.mjs`. This is a pure review API, not an executable CLI or
runtime gate. Preserve evidence privately; only tests here use invented
synthetic counters. Reuse the existing `reviewPilotBudget` schema and its
independently approved 10+90 phases, strict complete exact integrity checks,
settled usage and unsampled CPU gate. A first phase alone yields zero.

`observation` requires:
- Existing pilot source commit and fixture digest, independent scope/quotas/
  complete counter attestations, and the same snapshot shape documented in
  README.md. This snapshot must be newer than the sealed second phase,
  no more than 15 minutes before supplied UTC `now`, on that exact quota
  day. Sealed pilot storage and per-namespace counters must remain idle
  (daily request/read/write/duration counters reset UTC).
- Fresh quotas (no greater than the approved historical ceilings), explicit
  remaining ordinary workload for all dimensions, and separate >=20%
  reserves. Include Worker requests, DO requests, read/write rows, duration
  milli-GB-s, account storage and per-object storage. Missing/invalid
  evidence means zero; a real unrelated-use value of zero requires evidence.
- Separately attested target archive scope (64-hex opaque fingerprints
  `pilotScopeSha256` and distinct `archiveScopeSha256`,
  `archiveScopeVerified:true`, `archiveAsOf` equals snapshot cutoff).
  `archiveStorageMeterBytes` is its separately observed provider storage
  total, already included in account but not in sealed pilot storage.
  `archiveShards` is all sixteen exact named shards, in canonical order,
  each with observed `payloadBytes`, `physicalBytes`, `objectCount`.
  Physical gaps above meter are conservatively added to the account used
  bytes; never assume evenly distributed or empty shards.
- `archiveCpu` same target scope/cutoff; `from` strict UTC within 30 minutes,
  `unsampled:true`, `allCountersIncludeFailures:true`, positive exact
  invocation `samples`, `failures:0`, numeric p95 < 8ms and max < 10ms.
  This must be observed, not inferred from local elapsed times. The historical
  pilot CPU gate alone cannot certify an unmeasured target. No candidate RPC
  savings assumed; target could require a separate explicitly approved pilot.

Rates use the **larger** of rounded hosted-pilot per-report slopes with 20%
churn uplift and local measured baseline floors (22 RPC, 27 returned rows,
11 logical changed rows, 172,839 physical bytes from the 1k ceiling-profile
rehearsal including revisions). Returned/changed local rows are not billed
SQL counts and cannot substitute for the pilot observations. Applying the
uplift is conservative arithmetic, not a worst-case workload bound.
Archive object count uses six per ID (five full objects plus churn reserve).
Each wave is capped at 1,000 (existing initial-wave limit); all incremental
bytes and objects could hit the most loaded shard, with separate 20%
payload/physical/object reserves under actual repository 200MB/250MB/10k
caps. No default verified headroom. Any dimension exhausted → zero.

Use existing SHA-pinned v1 candidate manifest parser with exact scanner
commit. Its generated_at must be strict UTC ISO, no future time, on the
same UTC quota day and no more than 24 hours before the fresh cutoff. A
UTC reset requires newly observed and pinned candidate metadata. `inventory` must be independently attested (`scopeVerified:true`),
same cutoff `asOf`, exact `archiveScopeSha256` and candidate
`manifestSha256`, `releases` array up to 50k of exact known registry,
extensionId, version, scannerBuild. The independent 50k review-input ceiling allows 10k IDs plus multiple historical release/build generations; it does not increase the 10k candidate limit, provider quota, archive caps or 1k wave cap. Above that limit, fail closed with an explicit reason rather than silently dropping historical rows. This is coverage inventory, not artifact
provenance, ACL or publication evidence. The planner suppresses only exact
covered release tuples, prioritizes uncovered distinct lowercase logical IDs across providers over
version/build/provider refresh. A previously covered logical ID in another
registry still needs exact provider-specific work, but never adds another
distinct extension to the model. Within each class, prioritize known changes
and rank; withhold
cached/unknown origin. v1 candidates are not immutable artifact identities;
every selected item must independently pass exact artifact/provider/platform,
attempt/receipt/ACL and publication admission before any live action.
Unverified inventory or mismatched cutoff/scope/digest blocks entire wave.

Returns review-only selection, reason, as-of, limiting dimensions and
remaining eligible count. Always `activationAuthorized:false`,
`currentHeadroomVerified:false`, `hostedSingleRpcSavingsAssumed:false`;
operator attestation is not authenticated live headroom. No automatic queue,
rollover, retries, approvals or future schedule. Refresh every cutoff/day.

## 10k schedule: conditional model, not live capacity

Prior 10k mixed actual local archive measurement and 1k ceiling measurement
are in SCALE-REHEARSAL.md; RPC optimization is in SINGLE-RPC-STAGING.md.
At current candidate RPC costs alone, with 20% reserve and no other calls,
6,926/day is an optimistic math ceiling (5,194 at 20k other calls; 3,463 at
40k). Without measured candidate hosting those savings must not be used for
admission. Even with all headroom, existing 1k wave cap requires at least
10 quota days at one approved wave/day. The most-loaded-shard bound can be
much tighter, so don't promise a 10-day rollout.

Example sensitivity (entirely hypothetical): 240,000 physical bytes/ID
after max slope + churn; initially empty target, after each wave assume max
shard grows by 12,000 payload /13,000 physical bytes and 0.35 objects per
distinct ID (rounded up, roughly ceiling 1k profile skew, not a guarantee).
Account daily quotas, CPU and other usage assumed sufficient. Each day choose
min(1,000, floor((160M-12,000*seeded)/240,000),
floor((200M-13,000*seeded)/240,000), floor((8,000-ceil(.35*seeded))/6),
remaining). Re-evaluate from actual observations rather than apply this
illustration. One possible schedule under these assumptions:

| UTC day | New IDs | Total |
|---:|---:|---:|
| 1 | 666 | 666 |
| 2 | 633 | 1299 |
| 3 | 601 | 1900 |
| 4 | 571 | 2471 |
| 5 | 543 | 3014 |
| 6 | 515 | 3529 |
| 7 | 490 | 4019 |
| 8 | 465 | 4484 |
| 9 | 442 | 4926 |
| 10 | 420 | 5346 |
| 11 | 399 | 5745 |
| 12 | 379 | 6124 |
| 13 | 360 | 6484 |
| 14 | 342 | 6826 |
| 15 | 325 | 7151 |
| 16 | 309 | 7460 |
| 17 | 293 | 7753 |
| 18 | 279 | 8032 |
| 19 | 265 | 8297 |
| 20 | 251 | 8548 |
| 21 | 239 | 8787 |
| 22 | 227 | 9014 |
| 23 | 215 | 9229 |
| 24 | 205 | 9434 |
| 25 | 194 | 9628 |
| 26 | 185 | 9813 |
| 27 | 176 | 9989 |
| 28 | 11 | 10000 |

That example reaches 10k on day 28; worsening skew, preview churn or other
traffic could block earlier. Better sharding evidence or a separately
reviewed design is required before relaxing the deliberately pessimistic
single-shard debit. Storage alone is not proof of scanner throughput,
freshness, actual report coverage, app publication or readiness to sell.

## Tests

```sh
npx vitest run scripts/private-do-pilot/pilot-budget-review.test.mjs
```

52 local tests passed, including nine new planner cases: incomplete pilot,
stale or wrong scope, unknown/current CPU, quota exhaustion across all
dimensions, separate target meter/physical gap and archive caps, exact
inventory and pinned manifest, 10k synthetic distinct manifest bound. No
provider/account/real data accessed or modified.
