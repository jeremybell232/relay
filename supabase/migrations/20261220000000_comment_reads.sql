-- Which comments each person has read in a file (app/api/projects/[id]/reads). threads:
-- thread id -> when its newest comment they've seen was written. Threads not in it count
-- from `since` (null: nothing's been read).
create table if not exists public.comment_reads (
  user_id uuid not null references auth.users (id) on delete cascade,
  project_id uuid not null references public.projects (id) on delete cascade,
  threads jsonb not null default '{}',
  since timestamptz,
  primary key (user_id, project_id)
);
-- Server only (no policies): nobody reads or writes this from a browser.
alter table public.comment_reads enable row level security;
-- Files people have already opened start out read; only what's new from now on isn't.
insert into public.comment_reads (user_id, project_id, since)
  select user_id, project_id, now() from public.user_project_prefs
  on conflict do nothing;
