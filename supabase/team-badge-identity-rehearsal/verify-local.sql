-- Run only in a disposable LOCAL PostgreSQL cluster as its superuser:
-- createdb team_badge_identity_rehearsal
-- psql --no-psqlrc --dbname=team_badge_identity_rehearsal --file=verify-local.sql
-- Nothing is persisted even on success. This does not test hosted Supabase.
\set ON_ERROR_STOP on
begin;
do $$
begin
  if current_database() <> 'team_badge_identity_rehearsal' or inet_server_addr() is not null then
    raise exception 'Use a dedicated local socket rehearsal database';
  end if;
end
$$;

-- Reject an existing Supabase installation/cluster roles rather than touching
-- them. The synthetic roles and minimal dependencies are in this transaction.
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create schema auth;
create schema private;
grant usage on schema public, auth, private to anon, authenticated, service_role;
alter default privileges in schema public
  grant all on tables to anon, authenticated, service_role;

create table auth.users(id uuid primary key);
create table public.teams(id uuid primary key);
create table public.extensions(id text primary key);
create table public.scans(id uuid primary key);
create table public.scan_jobs(id uuid primary key);
create function auth.uid() returns uuid language sql stable
  as $$ select '00000000-0000-0000-0000-000000000001'::uuid $$;
-- Stub membership helpers for the fixture only; the policies and grants
-- below are from the unchanged actual team_badges migration.
create function private.is_team_member(target uuid) returns boolean language sql stable
  as $$ select target = '00000000-0000-0000-0000-000000000002'::uuid $$;
create function private.can_decide_for_team(target uuid) returns boolean language sql stable
  as $$ select private.is_team_member(target) $$;
\ir ../migrations/20260915160000_team_badges.sql

insert into auth.users values ('00000000-0000-0000-0000-000000000001');
insert into public.teams values ('00000000-0000-0000-0000-000000000002');
insert into public.extensions values ('fixture.test');
insert into public.scans values ('00000000-0000-0000-0000-000000000003');
insert into public.scan_jobs values ('00000000-0000-0000-0000-000000000004');
insert into public.team_badges
  (id,team_id,extension_id,badge_key,display_name,version,scan_id,scan_job_id,artifact_sha256,
   public_token,visibility,status,revoked_at,created_by)
values
  ('00000000-0000-0000-0000-000000000005','00000000-0000-0000-0000-000000000002',
   'fixture.test','fixture.test@1.0.0','Fixture','1.0.0',
   '00000000-0000-0000-0000-000000000003','00000000-0000-0000-0000-000000000004',
   repeat('a',64),'fixture-public-token','public','ready',null,'00000000-0000-0000-0000-000000000001'),
  ('00000000-0000-0000-0000-000000000006','00000000-0000-0000-0000-000000000002',
   'fixture.test','fixture.test@2.0.0','Fixture','2.0.0',null,null,null,
   'fixture-revoked-token','private','revoked',now(),'00000000-0000-0000-0000-000000000001');

create temp table prior_badge_acl as
  select relacl::text as privileges, relrowsecurity, relforcerowsecurity
  from pg_class where oid = 'public.team_badges'::regclass;
create temp table prior_badge_rows as
  select to_jsonb(b) as row_data from public.team_badges b;
create temp table prior_badge_policies as
  select to_jsonb(p) as row_data from pg_policies p where schemaname='public' and tablename='team_badges';

\ir schema.sql

do $$
declare
  role_name text;
  right_name text;
begin
  if exists (select * from prior_badge_acl except
      select relacl::text, relrowsecurity, relforcerowsecurity from pg_class where oid='public.team_badges'::regclass)
    or exists (select * from prior_badge_rows except select to_jsonb(b) from public.team_badges b)
    or (select count(*) from prior_badge_rows) <> (select count(*) from public.team_badges)
    or exists (select * from prior_badge_policies except
      select to_jsonb(p) from pg_policies p where schemaname='public' and tablename='team_badges')
    or (select count(*) from prior_badge_policies) <>
      (select count(*) from pg_policies where schemaname='public' and tablename='team_badges') then
    raise exception 'Legacy rows, policies or grants changed';
  end if;
  if exists (select 1 from public.team_badge_release_bindings)
    or not (select relrowsecurity from pg_class where oid='public.team_badge_release_bindings'::regclass)
    or exists (select 1 from pg_policies where schemaname='public' and tablename='team_badge_release_bindings') then
    raise exception 'The sidecar must be empty, RLS enabled and without policies';
  end if;
  foreach role_name in array array['anon','authenticated','service_role'] loop
    foreach right_name in array array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER'] loop
      if has_table_privilege(role_name,'public.team_badge_release_bindings',right_name) then
        raise exception 'Unexpected sidecar table privilege: % %',role_name,right_name;
      end if;
    end loop;
    foreach right_name in array array['SELECT','INSERT','UPDATE','REFERENCES'] loop
      if has_any_column_privilege(role_name,'public.team_badge_release_bindings',right_name) then
        raise exception 'Unexpected sidecar column privilege: % %',role_name,right_name;
      end if;
    end loop;
  end loop;
end
$$;

-- Existing team analysts can still edit legacy presentation fields; they
-- cannot forge sidecar identity even with table-level default privileges.
set local role authenticated;
update public.team_badges set display_name='Fixture updated' where badge_key='fixture.test@1.0.0';
do $$
begin
  if not exists (select 1 from public.team_badges where display_name='Fixture updated') then
    raise exception 'Existing authenticated update stopped working';
  end if;
  begin
    insert into public.team_badge_release_bindings values
      ('00000000-0000-0000-0000-000000000005','00000000-0000-0000-0000-000000000003',
       'vs-marketplace','fixture.test','1.0.0','linux-x64',repeat('a',64));
    raise exception 'Authenticated client was able to forge sidecar identity';
  exception when insufficient_privilege then null;
  end;
end
$$;
reset role;

-- Owner may populate synthetic data for structural testing only.
insert into public.team_badge_release_bindings values
  ('00000000-0000-0000-0000-000000000005','00000000-0000-0000-0000-000000000003',
   'vs-marketplace','fixture.test','1.0.0','linux-x64',repeat('a',64));

-- Deleting the synthetic report removes the candidate binding and keeps the token.
delete from public.scans where id='00000000-0000-0000-0000-000000000003';
do $$
begin
  if exists (select 1 from public.team_badge_release_bindings)
    or not exists (select 1 from public.team_badges where public_token='fixture-public-token' and scan_id is null)
    or not exists (select 1 from public.team_badges where public_token='fixture-revoked-token' and status='revoked') then
    raise exception 'Report deletion broke legacy token semantics';
  end if;
end
$$;
rollback;
