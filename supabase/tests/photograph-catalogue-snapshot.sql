-- Run with psql in an empty disposable PostgreSQL cluster only.
\set ON_ERROR_STOP on
create role anon;
create role authenticated;
create role denied;
create table public.photographs (
  id uuid primary key default gen_random_uuid(), storage_path text, filename text,
  image_width int, image_height int, captured_at date, updated_at timestamptz,
  title text, alt_text text, sort_order int, description text, caption_mode text,
  custom_caption text, text_revision int, unlisted_field text
);
create table public.photo_oklab_features (
  photograph_id uuid, rank int, hex text, oklab_l real, oklab_a real, oklab_b real,
  weight real, primary key (photograph_id, rank)
);
create table public.photo_palette_colours (
  photograph_id uuid, rank int, hex text, lab_l real, lab_a real, lab_b real,
  weight real, primary key (photograph_id, rank)
);
grant select on public.photographs, public.photo_oklab_features, public.photo_palette_colours to anon, authenticated;
alter table public.photographs enable row level security;
create policy visible on public.photographs for select to anon using (sort_order <= 1002);
create policy all_photos on public.photographs for select to authenticated using (true);

\ir ../migrations/20261226000000_photograph_catalogue_snapshot.sql

do $$
begin
  assert not has_function_privilege('denied', 'public.photograph_catalogue_snapshot(boolean)', 'EXECUTE');
  assert public.photograph_catalogue_snapshot(true) = '[]'::jsonb;
end $$;
insert into public.photographs (filename, storage_path, image_width, image_height, sort_order)
select i || '.jpg', 'uploads/' || i || '.jpg', 900, 600, i from generate_series(1003, 1, -1) i;
insert into public.photo_oklab_features
select id, i, '#112233', 0.3, 0, 0, 0.2 from public.photographs cross join generate_series(5, 1, -1) i
where sort_order <= 201;
insert into public.photo_palette_colours
select id, 1, '#000000', 0, 0, 0, 1 from public.photographs where sort_order in (1, 1001);

set role anon;
do $$
declare
  rows jsonb := public.photograph_catalogue_snapshot(true);
begin
  assert jsonb_array_length(rows) = 1002;
  assert rows->0->>'filename' = '1.jpg';
  assert not (rows->0 ? 'unlisted_field');
  assert rows->0->'palette'->0 ? 'oklab_l';
  assert rows->200->'palette'->4->>'rank' = '5';
  assert rows->1000->'palette'->0 ? 'lab_l';
  assert rows->1001->'palette' = '[]'::jsonb;
  assert public.photograph_catalogue_snapshot(false)->0->'palette' = '[]'::jsonb;
end $$;
set role authenticated;
do $$
begin
  assert jsonb_array_length(public.photograph_catalogue_snapshot(true)) = 1003;
end $$;
reset role;
