begin;

create table private.photograph_catalogue_revision (
  singleton boolean primary key default true check (singleton),
  revision bigint not null check (revision >= 0)
);
insert into private.photograph_catalogue_revision (revision) values (0);

create table private.photograph_catalogue_changes (
  transaction_id xid8 primary key
);

revoke all on table private.photograph_catalogue_revision, private.photograph_catalogue_changes
  from public, anon, authenticated, service_role;
alter table private.photograph_catalogue_revision enable row level security;
alter table private.photograph_catalogue_changes enable row level security;

create function private.queue_photograph_catalogue_revision() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  insert into private.photograph_catalogue_changes (transaction_id)
  values (pg_current_xact_id())
  on conflict (transaction_id) do nothing;
  return null;
end;
$$;

create function private.advance_photograph_catalogue_revision() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  update private.photograph_catalogue_revision
  set revision = revision + 1 where singleton;
  if not found then
    raise exception 'Missing photograph catalogue revision';
  end if;

  delete from private.photograph_catalogue_changes
  where transaction_id = new.transaction_id;
  return null;
end;
$$;

revoke all on function private.queue_photograph_catalogue_revision(),
  private.advance_photograph_catalogue_revision() from public, anon, authenticated, service_role;

-- Take the shared counter lock after ordinary writes and any FK cascades. The
-- change marker deduplicates writes in the same transaction, including backfills.
create constraint trigger advance_photograph_catalogue_revision
after insert on private.photograph_catalogue_changes
deferrable initially deferred
for each row execute function private.advance_photograph_catalogue_revision();

-- Row triggers let RLS-filtered writes affect zero rows without invalidating the catalogue.
do $$
declare
  table_name text;
begin
  foreach table_name in array array[
    'photographs', 'photo_palette_analyses', 'photo_palette_colours',
    'photo_oklab_analyses', 'photo_oklab_features'
  ] loop
    execute format('create trigger queue_photograph_catalogue_revision
      after insert or update or delete on public.%I
      for each row execute function private.queue_photograph_catalogue_revision()', table_name);
    execute format('create trigger queue_photograph_catalogue_truncate
      after truncate on public.%I
      for each statement execute function private.queue_photograph_catalogue_revision()', table_name);
  end loop;
end;
$$;

create function private.read_photograph_catalogue_revision() returns text
language sql stable security definer
set search_path = ''
return (select revision::text from private.photograph_catalogue_revision where singleton);

-- The parsed SQL body calls the private reader without granting schema or
-- table access. Only the counter read uses elevated privileges.
create function public.photograph_catalogue_revision() returns text
language sql stable security invoker
set search_path = ''
return private.read_photograph_catalogue_revision();

-- Revisions identify committed state. Use this RPC in a separate read transaction,
-- as PostgREST does, rather than in the transaction performing catalogue writes.
create function public.photograph_catalogue_snapshot_at(include_palettes boolean, expected_revision text)
returns jsonb
language sql stable security invoker
set search_path = ''
as $$
  with catalogue as materialized (
    select public.photograph_catalogue_snapshot(include_palettes) as photos
    where public.photograph_catalogue_revision() = expected_revision collate "C"
  )
  select coalesce((
    -- The read has now locked the source relations. TRUNCATE can replace their
    -- storage even for older MVCC snapshots that hadn't yet locked them.
    select case when exists (
      select from pg_catalog.pg_class
      where oid in ('public.photographs'::regclass, 'public.photo_oklab_features'::regclass,
        'public.photo_palette_colours'::regclass)
      and relfilenode is distinct from pg_relation_filenode(oid)
    ) then '{"changed":true}'::jsonb else photos end
    from catalogue
  ), '{"changed":true}'::jsonb);
$$;

revoke all on function private.read_photograph_catalogue_revision(),
  public.photograph_catalogue_revision(),
  public.photograph_catalogue_snapshot_at(boolean, text) from public, anon, authenticated, service_role;
grant execute on function private.read_photograph_catalogue_revision(),
  public.photograph_catalogue_revision(),
  public.photograph_catalogue_snapshot_at(boolean, text) to anon, authenticated;

notify pgrst, 'reload schema';

commit;
