# Provider-qualified job identity (inactive SQLite rehearsal)

The production and current staging worker continue to use their existing schema.
This file is not a migration, and must never be copied into an automatically
applied migration directory. No rollout or hosted data write is authorized.

`provider-job-identity-rehearsal.sql` uses the actual private job table, an
immutable sidecar, guarded parent rebind and a provider-qualified claim view.
An atomic admission transaction must insert parent job, sidecar, and event
together. Active collision detection keys on registry, canonical lowercase
extension ID, exact version and platform, while scanner build and purpose are
immutable per job; a different build/purpose against an occupied slot must
fail closed. A successful terminal job does not permanently reserve the slot.
The fixture proves two providers and two Marketplace platforms remain distinct,
conflicting admission rolls back a multi-job cohort, malformed/unmatched sidecars
are rejected, and the claim view excludes every provider-less row. Direct sidecar
updates/deletions and replacement of either the sidecar or its bound parent
are rejected. A synthetic parent-delete fixture checks that a real foreign-key
cascade occurs only after the parent is removed; this is not permission to
delete jobs, and retention policy remains a separate operator decision.

The explicit `universal` logical slot is the only Open VSX platform accepted
in this rehearsal. This does not prove that its bytes or platform are available.
The parked scanner's Open VSX downloader requires omitted platform selection;
a future reviewed exact protocol must define and test that mapping, rather than
silently replacing a requested platform or provider.

## Integration checklist (still inactive)

1. Add an explicit fresh-only registry input (no default), exact tuple parsing,
   and bound the catalog lookup to known IDs with no report hydration. Keep the
   legacy route's behavior byte-for-byte unchanged.
2. Replace the fresh route's bare-ID active lookup, dedup and race guards with
   provider-qualified tuple comparison; insert job + sidecar + event in one D1
   transaction. Exact active duplicate reuse needs matching build, purpose,
   and stable row state inside the transaction; it must not create a new job.
   The SQL rehearsal tests conflict/rollback, not the HTTP dedup adapter.
3. Claim only a candidate selected via the exact view in the same UPDATE, return
   provider and platform from the same immutable job identity, and retain #242's
   attempt fence. Unknown or mismatched identity must fail closed, not fall back
   or silently claim a provider-less row. The view alone cannot fence existing
   direct writers that bypass it.
4. Wire the scanner's explicit provider selection to the protected claim and
   signed callback. Independently verify acquired bytes, manifest identity,
   platform, exact artifact digest and receipt before accepting publication;
   this sidecar is a requested target, **not acquisition provenance**.
5. Rehearse actual routes and real storage and ACL parity, seed only new jobs,
   reconcile existing queue with operator, and prevent any old scheduler/direct
   writer from bypassing these contracts. No historical backfill guesses, no
   binding change, no deletion, no activation without separate approval.

The fresh-only route adapters now implement steps 1–3 using this schema in the
actual HTTP fixture. The catalog check confirms only an unambiguous bare ID; it
does not authenticate provider listing, version, platform, or acquired bytes.
The claim adapter skips provider-less orphans even if oldest; schema absence
fails closed rather than falling back. HTTP callback provider-request matching,
independent acquisition verification, direct writer fences, and hosted proof are
still required before activation. Nothing applies the schema at deployment.
Tests use real SQLite in memory, not hosted D1 evidence.
