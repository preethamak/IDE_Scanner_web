-- OFFLINE REHEARSAL ONLY. Not in supabase/migrations.
-- Do not apply to any linked or deployed database. No legacy backfill.
-- The local verifier includes this file inside a single rollback transaction;
-- a separately approved production plan would also have to be atomic.
-- This sidecar is not writable/readable by ordinary clients, including existing
-- authenticated team analysts who may update the original badge table.
-- Provenance validation, a privileged issuer and per-team uniqueness are later gates.
create table public.team_badge_release_bindings (
  badge_id uuid primary key references public.team_badges(id) on delete cascade,
  scan_id uuid not null references public.scans(id) on delete cascade,
  registry text not null check (registry in ('vs-marketplace', 'openvsx')),
  extension_id text not null check (
    char_length(extension_id) between 3 and 256
    and extension_id collate "C" ~ '^[a-z0-9_-]+[.][a-z0-9_.-]+$'
  ),
  version text not null check (
    char_length(version) between 1 and 64
    and version collate "C" ~ '^[A-Za-z0-9_.+-]+$'
  ),
  target_platform text not null check (
    char_length(target_platform) between 1 and 64
    and target_platform collate "C" ~ '^[a-z0-9][a-z0-9_.-]*$'
    and target_platform not in ('unknown', 'unspecified', 'none', 'null')
  ),
  artifact_sha256 text not null check (
    char_length(artifact_sha256) = 64
    and artifact_sha256 collate "C" ~ '^[a-f0-9]{64}$'
  )
);

create index team_badge_release_bindings_scan_idx
  on public.team_badge_release_bindings(scan_id);

alter table public.team_badge_release_bindings enable row level security;

-- No policies, RPC, or client grants are part of this rehearsal. Revoke
-- default privileges as well, rather than relying only on RLS (service_role
-- may bypass RLS but must not have a table privilege by default).
revoke all on public.team_badge_release_bindings from public, anon, authenticated, service_role;
