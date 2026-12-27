begin;

-- A scalar JSON result keeps the catalogue in one statement snapshot even
-- when the PostgREST row limit is smaller than the catalogue.
create function public.photograph_catalogue_snapshot(include_palettes boolean)
returns jsonb
language sql stable security invoker
set search_path = ''
as $$
  select coalesce(jsonb_agg(photo order by photo.sort_order nulls last,
    photo.captured_at desc nulls last, photo.filename desc, photo.id), '[]'::jsonb)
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
  ) photo;
$$;

revoke all on function public.photograph_catalogue_snapshot(boolean) from public;
grant execute on function public.photograph_catalogue_snapshot(boolean) to anon, authenticated;

commit;
