-- The bell on the projects page (packages/server/src/notifications.js): what each person
-- has been told about, whether or not they get emails. Only pointers are kept; names and
-- text are looked up when shown, so edits and deletions are honoured.
create table if not exists public.notifications (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  project_id uuid references public.projects (id) on delete cascade,
  org_id uuid references public.orgs (id) on delete cascade,
  kind text not null check (kind in ('comment', 'reply', 'tag', 'resolved', 'joined')),
  ref text not null, -- a comment's id, resolved:<thread id>, or an invite's id
  actor uuid references auth.users (id) on delete cascade, -- who joined (comments say who themselves)
  created_at timestamptz not null default now(),
  read_at timestamptz
);
create unique index if not exists notifications_once on public.notifications (user_id, coalesce(project_id, '00000000-0000-0000-0000-000000000000'::uuid), ref);
create index if not exists notifications_newest on public.notifications (user_id, created_at desc);
-- Server only (no policies): nobody reads or writes this from a browser.
alter table public.notifications enable row level security;
-- Start with what's known already, as read.
insert into public.notifications (user_id, project_id, kind, ref, created_at, read_at)
  select user_id, project_id, kind, comment_id, created_at, now() from public.comment_notices
  on conflict do nothing;
insert into public.notifications (user_id, project_id, org_id, kind, ref, actor, created_at, read_at)
  select i.invited_by, i.project_id, i.org_id, 'joined', i.id::text, p.id, i.accepted_at, now()
    from public.invites i join public.profiles p on lower(p.email) = lower(i.email)
   where i.accepted_at is not null and i.invited_by is not null and i.invited_by <> p.id
  on conflict do nothing;
