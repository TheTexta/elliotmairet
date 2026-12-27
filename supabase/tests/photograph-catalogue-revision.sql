-- Run with psql in an empty disposable PostgreSQL cluster only.
\ir photograph-catalogue-snapshot.sql

create role service_role;
create schema private;
grant usage on schema private to authenticated;

create table public.photo_palette_analyses (
  photograph_id uuid primary key references public.photographs(id) on delete cascade,
  algorithm text not null default 'legacy'
);
create table public.photo_oklab_analyses (
  photograph_id uuid primary key references public.photographs(id) on delete cascade
);
insert into public.photo_oklab_analyses select distinct photograph_id from public.photo_oklab_features;
alter table public.photo_oklab_features add foreign key (photograph_id)
  references public.photo_oklab_analyses(photograph_id) on delete cascade;
alter table public.photo_palette_colours add foreign key (photograph_id)
  references public.photographs(id) on delete cascade;

alter table public.photo_oklab_features enable row level security;
create policy limited_features on public.photo_oklab_features for select to anon using (rank < 5);
create policy all_features on public.photo_oklab_features for select to authenticated using (true);
grant update (description) on public.photographs to authenticated;
grant select, update on public.photo_palette_colours to service_role;

-- These legacy ranks are readable even when the parent photograph is hidden.
update public.photographs set id = '00000000-0000-0000-0000-000000001003' where sort_order = 1003;
insert into public.photo_palette_colours
select id, i, '#223344', 30, 1, 2, 0.25
from public.photographs cross join generate_series(4, 2, -1) i where sort_order in (1001, 1003);

\ir ../migrations/20261226000001_photograph_catalogue_revision.sql
\ir ../migrations/20261227182550_guard_photograph_snapshots.sql

do $$
begin
  assert not has_schema_privilege('anon', 'private', 'USAGE');
  assert not has_table_privilege('authenticated', 'private.photograph_catalogue_revision', 'SELECT');
  assert not has_table_privilege('authenticated', 'private.photograph_catalogue_revision', 'UPDATE');
  assert not has_table_privilege('service_role', 'private.photograph_catalogue_changes', 'INSERT');
  assert not has_function_privilege('authenticated', 'private.advance_photograph_catalogue_revision()', 'EXECUTE');
  assert not has_function_privilege('service_role', 'public.photograph_catalogue_revision()', 'EXECUTE');
  assert not has_function_privilege('denied', 'public.photograph_catalogue_revision()', 'EXECUTE');
  assert not has_function_privilege('denied', 'public.photograph_catalogue_snapshot_at(boolean,text)', 'EXECUTE');
  assert not has_function_privilege('denied', 'public.photograph_catalogue_snapshot(boolean)', 'EXECUTE');
  assert not has_function_privilege('denied', 'public.photograph_palette_snapshot(uuid)', 'EXECUTE');
  assert not has_function_privilege('service_role', 'public.photograph_palette_snapshot(uuid)', 'EXECUTE');
end $$;

set role anon;
do $$
declare
  rows jsonb := public.photograph_catalogue_snapshot_at(true, '0');
  features jsonb := public.photograph_palette_snapshot((rows->0->>'id')::uuid);
  legacy jsonb := public.photograph_palette_snapshot((rows->1000->>'id')::uuid);
begin
  assert public.photograph_catalogue_revision() = '0';
  assert jsonb_array_length(rows) = 1002;
  assert rows = public.photograph_catalogue_snapshot(true);
  assert rows->0->'palette'->3->>'rank' = '4';
  assert jsonb_array_length(rows->0->'palette') = 4;
  assert rows->1000->'palette'->0 ? 'lab_l';
  assert features = rows->0->'palette';
  assert jsonb_path_query_array(features, '$[*].rank') = '[1,2,3,4]'::jsonb;
  assert features->0 ? 'oklab_l' and not (features->0 ? 'lab_l');
  assert legacy = rows->1000->'palette';
  assert jsonb_path_query_array(legacy, '$[*].rank') = '[1,2,3,4]'::jsonb;
  assert public.photograph_palette_snapshot((rows->1001->>'id')::uuid) = '[]'::jsonb;
  assert public.photograph_palette_snapshot('00000000-0000-0000-0000-000000001003') = '[]'::jsonb;
  assert public.photograph_palette_snapshot('00000000-0000-0000-0000-000000009999') = '[]'::jsonb;
  assert public.photograph_palette_snapshot(null) = '[]'::jsonb;
  assert public.photograph_catalogue_snapshot_at(false, '0') = public.photograph_catalogue_snapshot(false);
  assert public.photograph_catalogue_snapshot_at(true, '00') = '{"changed":true}'::jsonb;
  assert public.photograph_catalogue_snapshot_at(true, null) = '{"changed":true}'::jsonb;
end $$;
set role authenticated;
do $$
declare
  rows jsonb := public.photograph_catalogue_snapshot_at(true, '0');
begin
  assert jsonb_array_length(rows) = 1003;
  assert jsonb_array_length(rows->0->'palette') = 5;
  assert jsonb_array_length(public.photograph_palette_snapshot((rows->0->>'id')::uuid)) = 5;
  assert jsonb_array_length(public.photograph_palette_snapshot('00000000-0000-0000-0000-000000001003')) = 3;
  begin
    update private.photograph_catalogue_revision set revision = 7;
    raise exception 'authenticated unexpectedly modified the counter';
  exception when insufficient_privilege then null;
  end;
end $$;
update public.photographs set description = 'RLS filters this update';
do $$
begin
  assert public.photograph_catalogue_revision() = '0';
  assert (select count(*) from public.photographs where description is not null) = 0;
end $$;
reset role;

begin;
update public.photographs set title = 'Retitled' where sort_order = 1;
update public.photo_oklab_features set oklab_l = 0.4 where rank = 1;
commit;
do $$
begin
  assert public.photograph_catalogue_revision() = '1';
  assert public.photograph_catalogue_snapshot_at(true, '0') = '{"changed":true}'::jsonb;
  assert public.photograph_catalogue_snapshot_at(true, '1')->0->>'title' = 'Retitled';
  assert public.photograph_catalogue_snapshot_at(true, '1')->0->'palette'->0->>'oklab_l' = '0.4';
end $$;

set role service_role;
update public.photo_palette_colours set lab_l = 40 where rank = 1;
reset role;
insert into public.photo_palette_analyses (photograph_id) select id from public.photographs where sort_order = 1001;
do $$
begin
  assert public.photograph_catalogue_revision() = '3';
  assert public.photograph_catalogue_snapshot_at(true, '3')->1000->'palette'->0->>'lab_l' = '40';
end $$;

-- Deleting the OKLab analysis cascades without deleting the photograph or its legacy palette.
delete from public.photo_oklab_analyses where photograph_id = (select id from public.photographs where sort_order = 1);
do $$
begin
  assert public.photograph_catalogue_revision() = '4';
  assert public.photograph_catalogue_snapshot_at(true, '4')->0->'palette'->0 ? 'lab_l';
end $$;
delete from public.photographs where sort_order = 1;
do $$
begin
  assert public.photograph_catalogue_revision() = '5';
  assert public.photograph_catalogue_snapshot_at(true, '5')->0->>'filename' = '2.jpg';
  assert not exists (select 1 from public.photo_palette_colours where photograph_id not in (select id from public.photographs));
end $$;

begin;
truncate public.photographs cascade;
rollback;
do $$
begin
  assert public.photograph_catalogue_revision() = '5';
  assert jsonb_array_length(public.photograph_catalogue_snapshot_at(true, '5')) = 1002;
end $$;

truncate public.photo_oklab_features;
do $$
begin
  assert public.photograph_catalogue_revision() = '6';
  assert public.photograph_catalogue_snapshot_at(true, '6')->0->'palette' = '[]'::jsonb;
end $$;

truncate public.photographs cascade;
do $$
begin
  assert public.photograph_catalogue_revision() = '7';
  assert public.photograph_catalogue_snapshot_at(true, '6') = '{"changed":true}'::jsonb;
  assert public.photograph_catalogue_snapshot_at(true, '7') = '[]'::jsonb;
  assert not exists (select 1 from private.photograph_catalogue_changes);
end $$;
