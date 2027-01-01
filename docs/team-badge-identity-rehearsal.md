# Provider-aware badge release binding: offline rehearsal

This is the first, **inactive** schema rehearsal for the
[badge identity contract](team-badge-operations.md). It changes no running
writer, reader, token path, migration discovery, configuration or deployment.
Do not apply either SQL template to a hosted database, including staging.

## Why a separate sidecar?

The existing Supabase badge migration grants authenticated team analysts
`INSERT` and `UPDATE` on the whole `public.team_badges` table, subject to its
existing RLS policies. Adding purported trusted provider-proof columns to
that table would inherit those table-level privileges. A separate candidate
binding table keeps the legacy badge interface and grants unchanged. The
Supabase template enables RLS, grants no policy or RPC, and explicitly revokes
all table privileges from PUBLIC, anon, authenticated and service_role
(including privileges supplied by defaults). The local verifier tests the
actual existing badge policy/grant DDL with synthetic dependencies and
default privileges; it does not test production roles or hosted policy helper
implementations.

The shared D1 template is outside **both** configured Wrangler migration
directories. It rehearses the same starting shape against the current and
legacy badge schema. The Supabase template is also outside its numbered
migrations directory. Neither template changes existing records or
constraints. Every existing badge begins unbound; no attempt is made to
guess provider or variant from old report metadata, catalog rows or watches.

A candidate consists of the badge ID, report ID, normalized registry
(`vs-marketplace` or `openvsx`), canonical lower-case extension ID, exact
case-preserved version, concrete lower-case target platform and canonical
lower-case SHA-256. There are no partial/pending bindings. A report or badge
deletion removes the associated sidecar; the existing token behavior remains
unchanged. Its report foreign-key lookup has a separate index.

This is structural validation, not provenance validation. Version and platform
checks are bounded syntactic shape; a syntactically shaped non-existent version
or invented platform can pass. They are not release resolution or platform
support checks. The foreign keys establish existence, not agreement between a
badge and a report. An explicit negative fixture demonstrates that a mismatched
but structurally valid candidate can exist and must not be treated as evidence. A candidate cannot certify freshness, RLS visibility or a scan's
provider. The future privileged issuer must compare the exact badge, its
original report and job, the acquisition claim, supported scanner build and
verified artifact identity; the future reader must fail closed on any
mismatch (including mutations by old writers). Pending claims need their own
generation-aware lifecycle. A new provider cannot reuse a legacy token.
The legacy unique key remains unchanged, so per-team/provider/variant/digest
issuance uniqueness, conditional concurrent issuance and indexed
reconciliation are **not yet implemented or enabled**. Fixture keys only
allow distinct synthetic rows, not a proposed production key algorithm.

## Run locally

With the repository's Node 22 dependencies installed:

```sh
npx vitest run scripts/team-badge-identity-rehearsal.test.mjs
```

This uses in-memory SQLite and the real private workspace and badge base
migrations from both D1 directories (0003, 0008, 0009). It checks identical
legacy rows and schema, empty sidecar, same-ID/version variants, malformed or
missing identity fields, duplicate binding, a deliberately mismatched but
structurally valid candidate, foreign-key cleanup, and inactive migration
discovery. This is
targeted synthetic parity; it is not a complete schema, hosted D1, or route
authorization rehearsal.

For actual PostgreSQL role and constraint rehearsal, use a **disposable local
PostgreSQL cluster** with none of the Supabase roles or schemas already
created. As its local superuser, with a Unix socket connection:

```sh
createdb team_badge_identity_rehearsal
psql --no-psqlrc --dbname=team_badge_identity_rehearsal \
  --file=supabase/team-badge-identity-rehearsal/verify-local.sql
```

The verifier rejects other database names, network connections and pre-existing
fixture roles/schemas, and rolls back all SQL. It is not invoked by application
CI; ordinary Node CI only checks the proposed Supabase SQL structure. Do not
connect it to a Supabase project, a shared cluster or a deployed instance.
Actual PostgreSQL execution, hosted ACL and role parity, and all later
contract gates must be verified before requesting a real migration.

## Activation remains prohibited

Follow the operations contract's acquisition, same-artifact reuse, route and
notification gates, representative storage/CPU/read/write measurements,
operator approval, exact isolated staging data identity and rollback checks
before promoting either template to a migration. Do not grant clients access,
enable Open VSX badge issuance, broaden watch writes, rekey legacy tokens or
mark old badges verified merely because this rehearsal passes.
