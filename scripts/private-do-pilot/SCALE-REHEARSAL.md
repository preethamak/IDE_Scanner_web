# Offline 10,000-extension archive scale rehearsal

This is a new **local-only** measurement of the exact report compactor, gzip
codec, content-addressed bucket adapter and 16-shard SQLite implementation.
It never invokes the hosted private pilot controller, deploys, changes any
caps or uses real data. The existing 100-report/500-object pilot remains
unchanged and its operator approval gates remain mandatory.

## Reproduce

From the repository root on Node with `node:sqlite`:

```sh
node scripts/private-do-pilot/pilot-scale-rehearsal.mjs 1000
node scripts/private-do-pilot/pilot-scale-rehearsal.mjs 10000
node scripts/private-do-pilot/pilot-scale-rehearsal.mjs 1000 ceiling
npx vitest run scripts/private-do-pilot/pilot-scale-rehearsal.test.mjs
```

All extension IDs are distinct and deterministic. Assumed mix (not a measured
production distribution): 80% small (20 files/3 findings/8 dependencies,
four 1 KiB previews), 15% medium (200/30/50, four 4 KiB previews), 5% large
(2,000/150/300, four 8 KiB previews). Hashes vary per extension and row.
The compactor strips raw previews and preserves bounded inventory. The first
wave stages five objects per extension with the real stage/readback path.
Every exact pointer is then read and decoded again. Exact retries for 1% add
no rows or physical bytes. Every tenth ID receives a version change with
unchanged file previews, so only its report object is added; both latest and
old release pointers are read and matched byte-for-byte. This revision sample
deliberately includes half large reports. There is no deletion or overwriting.
Unchanged previews are an optimistic assumption; changing previews add up to
four more unique objects per release. The prior ceiling-shaped 100-report
pilot measured 15.46 MB compressed payload / 16.12 MB physical for 100 distinct IDs;
linear scaling would be 1.55 GB payload / 1.61 GB physical at 10k, without
revisions (not measured at that scale). This is ~7x the mixed workload per ID.
The separate ceiling profile repeats the prior generator for 1,000 IDs;
its longer repeated structures and independently varying hex hashes give a
raw/gzip ratio unlike the small synthetic files, and actual entropy/distribution
remain unknown.

## Actual local measurements

Node v26.9.0, exact staging starting point `fe4e0e68679ed754d64add929f99a6eef4a666dd`,
2027-01-02 IST; sequential local SQLite in memory. All bytes decimal.
The 10k run used ~555 MB sampled peak process RSS. No real publication.

| Metric | 1,000 IDs | 10,000 IDs |
|---|---:|---:|
| Retained releases | 1,100 | 11,000 |
| Unique stored objects | 5,100 | 51,000 |
| Raw logical release payload (incl. reused previews) | 60,672,058 | 606,742,558 |
| Gzip unique payload | 21,785,111 | 217,845,947 |
| SQLite physical page bytes | 28,106,752 | 279,203,840 |
| Total logical pointer JSON bytes | 1,193,900 | 11,939,000 |
| Largest shard physical bytes | 2,338,816 | 18,796,544 |
| Smallest populated shard physical bytes | 1,347,584 | 15,749,120 |
| Max / mean shard physical size | 1.331 | 1.077 |
| Initial stage RPC calls | 15,000 | 150,000 |
| Independent full reread RPC calls | 5,000 | 50,000 |
| Exact retry RPC calls | 50 | 500 |
| Revision + old/new reread RPC calls | 1,700 | 17,000 |
| Total RPC calls | 21,750 | 217,500 |
| Total instrumented SQL statements | 74,340 | 741,240 |
| Total returned SQL rows | 26,978 | 268,628 |
| Total changed SQL rows | 10,216 | 102,016 |
| Report+four previews stage p50/p95 ms | 1.28/15.03 | 1.39/15.16 |
| Report+four previews exact read p50/p95 ms | 0.29/3.09 | 0.37/3.79 |
| New-version stage p50/p95 ms | 2.70/15.30 | 13.23/19.68 |
| Total elapsed ms | 6,073 | 71,745 |

### High-entropy ceiling profile (1,000 IDs, measured separately)

1,100 releases, 5,100 objects, 643,543,637 raw logical bytes, 168,374,707
unique gzip bytes, 172,838,912 physical bytes, largest shard 12,038,144
physical bytes, max/mean 1.114. Before revisions: 154,568,404 gzip and
158,842,880 physical bytes. Identical RPC and logical row counts to the
mixed 1,000 run; stage p50/p95 19.28/25.37ms, read p50/p95 5.26/9.66ms,
48,791ms elapsed, sampled peak RSS 409,899,008 bytes. Linear 10x extrapolation
with the same revision mix would give 1.68GB gzip / 1.73GB physical,
~120MB largest shard if skew remained constant. This is neither a measured
10k ceiling run nor a worst-case bound: all files, findings, dependencies,
and previews may differ. Observe total account and worst-shard headroom
before real writes; even a uniform 1.73GB consumes ~35% of 5GB before other
account data. Actual 10k mixed run max 3,280 objects/shard vs 10,000 cap;
additional retained releases can exhaust object count or byte caps.

The script reports all 16 exact shard capacities and access counters. SQL
counts are instrumented statements/results/changes in the local adapter,
including capacity instrumentation up to its totals snapshot; they are not
provider-metered rows, nor complete SQL engine scan work. Local timing is
elapsed time (not Worker CPU), with no network, contention, cold wake, ACL,
D1 metadata or queue costs. This verifies old release storage readback; the
application ACL and publication generation routing do not participate, and
are still prerequisites. A content hash does not authorize access.

## What this proves, and what to do next

Physical archive size fits the current rehearsal caps (each shard 200 MB
payload/250 MB physical/10k objects; 16 shards), in this specific mix and
retention pattern. Free DO [pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)
and [limits](https://developers.cloudflare.com/durable-objects/platform/limits/)
checked 2027-01-02: 100,000 DO requests/day, 100,000 SQL rows written/day,
5 million SQL rows read/day, 13,000 GB-s/day, 5 GB account storage. Daily
quota resets UTC. Use repository shard caps even if provider limits differ.

The binding hot path is **RPC count and write budget**, not compressed bytes:
new object = get (miss), put, get (verified). Five objects per new extension
cost 15 RPC calls, 10 logical changed SQL rows (plus first shard setup).
Independent readback is another five calls. A report-only read is one archive
RPC; a report plus four previews is five (excluding D1 and application
authorization). Seed 10k in one day is already impossible under Free in
this path even before usage elsewhere. At 20% request reserve and *zero*
unrelated traffic, a mathematical upper envelope is 4,000 newly seeded and
fully reread IDs per UTC day (three quota days minimum). This is **not** an
authorized operational budget; retries, revisions, controller overhead,
shared usage and actual hosted counters reduce it. The observed 1% retry +
10% revision scenario adds 1.75 RPC per initially seeded ID, cutting that
optimistic limit to floor(80,000/21.75)=3,678/day (still 3 days); 20,000
normal unrelated/read calls per day cuts it to 2,758/day (4 days). At 40,000
other calls, 1,839/day (6 days). These are scenario arithmetic, not quota
measurements. For report-and-preview browsing, 10,000 full reads alone would
consume 50,000 calls. Existing pilot budget
review allows at most 1,000 measured pilot-shaped reports in an initial wave.
The next real test must use its approved staged phases, then reconcile exact
hosted metering, CPU, account reserves, and current app traffic; do not run
this scale script against a remote service.

Remaining: validate actual representative report size distribution and
release churn, hosted free-quota and cold-start metering, app authentication
and historical ACL/route parity, provenance and real publication. No changes
to runtime, config, namespace, cloud, billing or activation were made here.
