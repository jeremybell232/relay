-- Files in the trash are deleted for good 30 days after they were trashed
-- (everything under a project goes with it: on delete cascade). A nightly pg_cron
-- job runs it; where pg_cron isn't available (the tests' PGlite) only the function
-- is made.
create or replace function public.purge_trash(older_than interval default interval '30 days')
returns integer
language sql
security definer
set search_path = public
as $$
  with gone as (delete from public.projects where deleted_at < now() - older_than returning 1)
  select count(*)::int from gone;
$$;
revoke all on function public.purge_trash(interval) from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron;
    perform cron.schedule('relay-purge-trash', '17 4 * * *', 'select public.purge_trash()');
  end if;
end
$$;
