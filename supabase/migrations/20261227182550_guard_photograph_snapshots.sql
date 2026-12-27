begin;

-- A null filter requests the whole catalogue. The detail RPC never passes null.
create function private.read_photograph_snapshot(include_palettes boolean, only_photograph_id uuid)
returns jsonb
language sql stable security invoker
set search_path = ''
as $$
  with catalogue as materialized (
    select coalesce(jsonb_agg(photo order by photo.sort_order nulls last,
      photo.captured_at desc nulls last, photo.filename desc, photo.id), '[]'::jsonb) as photos
    from (
      select p.id, p.storage_path, p.filename, p.image_width, p.image_height,
        p.captured_at, p.updated_at, p.title, p.alt_text, p.sort_order,
        p.description, p.caption_mode, p.custom_caption, p.text_revision,
        case when include_palettes then coalesce(
          (select jsonb_agg(feature order by feature.rank)
           from (
             select photograph_id, rank, hex, oklab_l, oklab_a, oklab_b, weight
             from public.photo_oklab_features where photograph_id = p.id
           ) feature),
          (select jsonb_agg(colour order by colour.rank)
           from (
             select photograph_id, rank, hex, lab_l, lab_a, lab_b, weight
             from public.photo_palette_colours where photograph_id = p.id
           ) colour),
          '[]'::jsonb
        ) else '[]'::jsonb end as palette
      from public.photographs p
      where only_photograph_id is null or p.id = only_photograph_id
    ) photo
  )
  -- TRUNCATE can replace storage after the statement snapshot but before
  -- the read locks its sources. Check once after materializing the result.
  select case
    when exists (
      select from pg_catalog.pg_class
      where oid in ('public.photographs'::regclass, 'public.photo_oklab_features'::regclass,
        'public.photo_palette_colours'::regclass)
      and relfilenode is distinct from pg_relation_filenode(oid)
    ) then '{"changed":true}'::jsonb
    when only_photograph_id is null then photos
    else coalesce(photos->0->'palette', '[]'::jsonb)
  end
  from catalogue;
$$;

create or replace function public.photograph_catalogue_snapshot(include_palettes boolean)
returns jsonb
language sql stable security invoker
set search_path = ''
return private.read_photograph_snapshot(include_palettes, null);

create or replace function public.photograph_catalogue_snapshot_at(include_palettes boolean, expected_revision text)
returns jsonb
language sql stable security invoker
set search_path = ''
return case when public.photograph_catalogue_revision() = expected_revision collate "C"
  then public.photograph_catalogue_snapshot(include_palettes)
  else '{"changed":true}'::jsonb end;

create function public.photograph_palette_snapshot(p_photograph_id uuid)
returns jsonb
language sql stable security invoker
set search_path = ''
return case when p_photograph_id is null then '[]'::jsonb
  else private.read_photograph_snapshot(true, p_photograph_id) end;

revoke all on function private.read_photograph_snapshot(boolean, uuid),
  public.photograph_palette_snapshot(uuid) from public, anon, authenticated, service_role;
grant execute on function private.read_photograph_snapshot(boolean, uuid),
  public.photograph_palette_snapshot(uuid) to anon, authenticated;

notify pgrst, 'reload schema';

commit;
