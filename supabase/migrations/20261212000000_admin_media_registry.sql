begin;

-- One read snapshot, not a paginated/possibly truncated public catalogue cache.
-- Keep the existing publication/cleanup RPCs authoritative for mutations.
create function public.admin_media_registry()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
	if not public.is_admin() then
		raise exception 'Administrator access is required';
	end if;

	return jsonb_build_object(
		'version', 1,
		'photographs', (
			select coalesce(jsonb_agg(jsonb_build_object(
				'id', photograph.id,
				'storage_path', photograph.storage_path,
				'filename', photograph.filename
			) order by photograph.id), '[]'::jsonb)
			from public.photographs as photograph
		),
		'jobs', (
			select coalesce(jsonb_agg(jsonb_build_object(
				'photograph_id', job.photograph_id,
				'storage_path', job.storage_path,
				'storage_provider', job.storage_provider,
				'operation', job.operation,
				'not_before', job.not_before,
				'updated_at', job.updated_at
			) order by job.storage_path), '[]'::jsonb)
			from private.storage_cleanup_jobs as job
		)
	);
end
$$;

revoke all on function public.admin_media_registry() from public, anon;
grant execute on function public.admin_media_registry() to authenticated;

-- Preserve the provider-returning cleanup contract. Recheck same-photograph
-- usage/windows at the final reservation boundary, not just in the Media UI.
-- Ship this atomically with the registry: a partial rollout must not expose
-- Media deletion with the older path-only guard.
create or replace function public.begin_storage_cleanup_job(job_storage_path text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
	cleanup_job private.storage_cleanup_jobs%rowtype;
begin
	if not public.is_admin() then
		raise exception 'Administrator access is required';
	end if;

	select *
	into cleanup_job
	from private.storage_cleanup_jobs as job
	where job.storage_path = job_storage_path
	for update;

	if not found
		or cleanup_job.operation not in ('upload', 'delete', 'cleanup')
		or cleanup_job.not_before > timezone('utc', now()) then
		return null;
	end if;

	if exists (
		select 1 from public.photographs as photograph
		where photograph.storage_path = cleanup_job.storage_path
			or photograph.id = cleanup_job.photograph_id
			or (
				cleanup_job.storage_provider = 'r2'
				and photograph.storage_path = '__image-sources/'
					|| encode(sha256(convert_to(cleanup_job.storage_path, 'UTF8')), 'hex')
					|| '.webp'
			)
	) or exists (
		select 1 from private.storage_cleanup_jobs as related
		where related.photograph_id = cleanup_job.photograph_id
			and related.not_before > timezone('utc', now())
	) then
		return null;
	end if;

	update private.storage_cleanup_jobs as job
	set operation = 'cleanup', updated_at = timezone('utc', now())
	where job.storage_path = cleanup_job.storage_path;

	return cleanup_job.storage_provider;
end
$$;

revoke all on function public.begin_storage_cleanup_job(text) from public, anon;
grant execute on function public.begin_storage_cleanup_job(text) to authenticated;

notify pgrst, 'reload schema';
commit;
