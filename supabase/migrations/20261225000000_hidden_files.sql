-- Files shared with you that you've removed from your projects page. You keep your access:
-- opening one again (from its link, say) puts it back. Goes with the share itself, so a
-- file shared with you anew shows.
create table if not exists public.hidden_files (
  project_id uuid not null,
  user_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (user_id, project_id),
  foreign key (project_id, user_id) references public.project_members (project_id, user_id) on delete cascade
);
create index if not exists hidden_files_project on public.hidden_files (project_id, user_id);
-- Server only (no policies): others on the file can't see that you've put it away.
alter table public.hidden_files enable row level security;
