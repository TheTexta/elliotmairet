-- Run only in an empty disposable cluster with a private Unix socket and dblink.
\ir photograph-catalogue-revision.sql

create extension dblink;
insert into public.photographs (id, filename, sort_order)
values ('00000000-0000-0000-0000-000000000001', 'one.jpg', 1);
insert into public.photo_oklab_analyses select id from public.photographs;
insert into public.photo_oklab_features
select id, i, '#112233', 0.3, 0, 0, 0.25 from public.photographs cross join generate_series(4, 1, -1) i;

do $$
declare
  socket_dir text := current_setting('unix_socket_directories');
  connection text;
  reader_pid int;
  writer_pid int;
  deadline timestamptz;
  rpc text;
  replacement text;
  request text;
  expected jsonb;
  result jsonb;
begin
  if socket_dir !~ '^/[^,]+$' then
    raise exception 'Use a single private Unix socket directory';
  end if;
  connection := format('host=%L port=%L dbname=%L user=%L',
    socket_dir, current_setting('port'), current_database(), current_user);
  perform dblink_connect('reader', connection);
  perform dblink_connect('writer', connection);
  perform dblink_exec('reader', 'set role anon');
  perform dblink_exec('writer', 'set lock_timeout = ''5s''');
  select pid into reader_pid from dblink('reader', 'select pg_backend_pid()') as t(pid int);
  select pid into writer_pid from dblink('writer', 'select pg_backend_pid()') as t(pid int);
  perform dblink_exec('writer', 'create temp table saved as table public.photo_oklab_features');
  foreach rpc in array array[
    'public.photograph_catalogue_snapshot(true)',
    'public.photograph_catalogue_snapshot_at(true, public.photograph_catalogue_revision())',
    'public.photograph_palette_snapshot(''00000000-0000-0000-0000-000000000001'')'
  ] loop
    request := format('select %s', rpc);
    foreach replacement in array array['truncate', 'delete from'] loop
      select palette into expected from dblink('writer',
        'select jsonb_agg(f order by rank) from saved f') as t(palette jsonb);
      if replacement = 'delete from' then
        perform dblink_exec('writer',
          'update saved set hex = case hex when ''#112233'' then ''#445566'' else ''#112233'' end');
      end if;
      -- Hold the same lock across both replacements. Only TRUNCATE swaps storage.
      perform dblink_exec('writer', format('begin;
        lock table public.photo_oklab_features in access exclusive mode;
        %s public.photo_oklab_features;
        insert into public.photo_oklab_features table saved', replacement));
      perform dblink_send_query('reader', request);
      deadline := clock_timestamp() + interval '5 seconds';
      while not writer_pid = any(pg_blocking_pids(reader_pid)) loop
        if clock_timestamp() >= deadline or dblink_is_busy('reader') = 0 then
          raise exception '% did not block behind %', rpc, replacement;
        end if;
        perform pg_sleep(0.01);
      end loop;
      perform dblink_exec('writer', 'commit');
      select body into strict result from dblink_get_result('reader') as t(body jsonb);
      perform * from dblink_get_result('reader') as t(body jsonb);
      if replacement = 'truncate' then
        assert result = '{"changed":true}'::jsonb, format('%s returned %s after TRUNCATE', rpc, result);
      else
        assert coalesce(result->0->'palette', result) = expected,
          format('%s did not return the complete old palette: %s', rpc, result);
        select palette into expected from dblink('writer',
          'select jsonb_agg(f order by rank) from saved f') as t(palette jsonb);
      end if;
      select body into strict result from dblink('reader', request) as t(body jsonb);
      assert coalesce(result->0->'palette', result) = expected,
        format('%s returned incomplete ranks after %s: %s', rpc, replacement, result);
      raise notice 'PASS % blocked behind %', rpc, replacement;
    end loop;
  end loop;
  perform dblink_disconnect('reader');
  perform dblink_disconnect('writer');
end $$;
