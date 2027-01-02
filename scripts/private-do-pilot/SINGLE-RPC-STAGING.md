# Single-RPC private immutable archive staging candidate (inactive)

The real local scale results in [SCALE-REHEARSAL.md](SCALE-REHEARSAL.md)
show the current path is constrained by calls, not only storage. A new
object currently requires get (miss), put, get (readback). The new explicit
`stageVerifiedDurableReportObject` candidate uses one shard RPC. It is only
exposed by the offline SQLite fixture; the existing bucket API, hosted
private pilot class, manifest and caps, runtime routes, ACL and D1
publication are unchanged.

The shard shares the exact existing append transaction: validate compressed
candidate, key and raw digest, load existing bytes, preserve the first
equivalent encoding or reject conflicting bytes, enforce ledger/object/
payload/physical limits, insert and read inside the SQL transaction, commit,
and sync. The candidate then reads the actual committed bytes after sync
in the same shard call, rejects any mismatch, and returns the stored bytes
and explicit created/reused result. The caller verifies size, exact decoded
raw text/digest, and JSON before returning the marker. It does not trust
an echoed input or a claimed digest; absence, invalid response, failed
sync and corrupt storage throw, without falling back or automatically
retrying. An uncertain sync can leave an immutable unreferenced object;
an explicit exact retry may safely reuse it locally. A real pilot retains
its stricter stop-on-uncertain protocol. No result grants authorization to
publish or locate a report; the existing app authority check must precede
any use. The caller still needs an atomic D1 pointer/report/job boundary.

## Reproduce

```sh
node scripts/private-do-pilot/pilot-scale-rehearsal.mjs 1000 mixed baseline
node scripts/private-do-pilot/pilot-scale-rehearsal.mjs 1000 mixed single-rpc
npx vitest run scripts/durable-report-object-staging.test.mjs scripts/durable-report-object-storage.test.mjs scripts/private-do-pilot/pilot-scale-rehearsal.test.mjs
```

Node v26.9.0, actual local SQLite, staging starting at
`2b045abf2b06a66cc6416378c50f381b2bac858c`. Same 1,000 distinct ID
workload, 100 new versions with all four previews unchanged, 10 exact
retries, independent full old/new release reads, no remote operations.

| Local result | Existing | Opt-in |
|---|---:|---:|
| Initial RPC | 15,000 | 5,000 |
| Independent full reread RPC | 5,000 | 5,000 |
| Exact retry RPC | 50 | 50 |
| Revision + old/new read RPC | 1,700 | 1,500 |
| Total RPC | 21,750 | 11,550 |
| Logical changed SQL rows | 10,216 | 10,216 |
| Returned SQL rows | 26,978 | 27,428 |
| Instrumented statements | 74,340 | 65,040 |
| Sync calls | 16,650 | 11,550 |
| Unique objects | 5,100 | 5,100 |
| Gzip payload bytes | 21,785,111 | 21,785,111 |
| Physical SQLite bytes | 28,106,752 | 28,106,752 |
| Stage p50/p95 ms | 1.28/15.03 | 1.25/13.73 |
| Exact read p50/p95 ms | 0.29/3.14 | 0.29/3.24 |
| Exact retry p50/p95 ms | 12.56/21.40 | 20.13/25.67 |
| Revision stage p50/p95 ms | 4.01/15.57 | 17.22/23.57 |
| Elapsed ms | 6,085 | 6,656 |

This reduces new-stage RPC by two thirds, total by 46.9%, without
reducing writes or forfeiting independent full readback. Retrying existing
objects verifies twice at shard level, then caller verifies, so the local
retry/revision path is slower. This is not evidence of faster hosted CPU,
duration, network transfer, or throughput. Actual SQL billed rows and
account quotas are unknown. Returning exact bytes is deliberately not a
lightweight proof-only shortcut, and RPC transport limits still apply.
The local fixture cannot authenticate a remote shard or prove production
durability; future hosted work needs operator approval and same-namespace
trusted RPC, actual metering and failure/ACL tests.

At 10k, extrapolated 50k initial RPC + 50k independent readback RPC already
fills Free 100k daily request cap before any ordinary browsing traffic.
The same revision/retry pattern gives 115,500 total RPC and 102,016
logical changed rows (16 initial shard setup rows), exceeding both daily
request and logical write allowances under even optimistic billing. This
model assumes the existing 16 shards and no changed-preview churn. Current
Free caps and UTC reset are in SCALE-REHEARSAL.md; not measured headroom.
At 20% reserve, 11.55 RPC per ID yields mathematical upper bounds of 6,926
IDs/day with zero other calls, 5,194 with 20k other calls and 3,463 with 40k.
Two or more UTC quota days are still necessary, potentially more because
actual shared write/CPU/duration need reserve too. Retention size must be
weighed independently (see measured 1k ceiling and 10k mixed).
No deployment or change to the existing 10+90 private hosted pilot gates;
the first real candidate would need a separate approved measurement and
the existing model's initial 1,000-report ceiling remains conservative.
