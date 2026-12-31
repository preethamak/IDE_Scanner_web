# Offline staging scan-generation preflight

This is a **local, default-off metadata check**, not a migration, binding generator, or
rollout gate that authorizes deployment. It is independent of the private Durable
Objects pilot and the SQL/data migration rehearsal. After those are verified, an
operator can use this check to review a proposed isolated staging topology before
any separate approval to provision or change bindings.

The existing staging scan database remains untouched. The proposed topology uses
the fresh staging-v2 database as current, the current staging scan database as
previous, a separate synthetic legacy database, and distinct staging registry and
agent databases. Names and IDs at this point are an intended metadata plan, not
evidence that such databases exist or are provisioned. If a separate test legacy
database cannot fit in the approved free allowance, stop; do not substitute a
production database or create one from this check.

Run with Node and the repository dependencies installed:

```sh
node scripts/staging-scan-generation-preflight.mjs --check < staging-plan.json
```

Example JSON (all IDs are synthetic placeholders; supply verified staging-only
metadata in a private local file, never credentials or data exports):

```json
{
  "mode": "offline-staging-scan-generation-v1",
  "target": {
    "branch": "staging",
    "worker": "abscissa-web-staging",
    "origin": "https://testui.abscissa.dev"
  },
  "existing_staging": {
    "registry_id": "00000001-0000-4000-8000-000000000000",
    "agent_id": "00000002-0000-4000-8000-000000000000",
    "scan_data_id": "00000003-0000-4000-8000-000000000000"
  },
  "scan_generations": {
    "current": {
      "database_id": "00000004-0000-4000-8000-000000000000",
      "database_name": "abscissa-scan-data-staging-v2"
    },
    "previous": {
      "database_id": "00000003-0000-4000-8000-000000000000",
      "database_name": "abscissa-scan-data-staging"
    },
    "legacy": {
      "database_id": "00000005-0000-4000-8000-000000000000",
      "database_name": "abscissa-scan-data-staging-legacy"
    }
  }
}
```

The checker requires canonical lowercase UUIDs, the exact staging target, unique
current/previous/legacy/registry/agent identities, and an exact match between
previous and the supplied existing staging scan writer. It rejects every D1
database ID (including optional preview ID) and name in the checked-in production
configuration. The intentionally narrow production declaration check also
requires the current writer targets in the recovery, promotion and catalog
workflows, and their existing explicit main-branch dispatch references, to agree
with the reviewed production topology. These are targeted declaration checks,
not a full workflow security audit or live Cloudflare identity verification.

Success reports only a stable plan SHA-256, status `OFFLINE_PLAN_VALID`,
`production_writer_declarations_verified: true`,
`cloud_identity_verified: false` and `activation_authorized: false`.
No raw IDs or deployable configuration are emitted. No provider APIs, cloud
credentials, environment variables, binding changes, or queue writes are used.
An operator separately verifies the actual staging resource IDs and free
allowance, repeats the exact data/permissions and hosted archive rehearsals,
reviews the generation routing change and rollback, and explicitly approves any
deployment. Do not attach this output to a production configuration or use it to
change the existing staging workflow.
