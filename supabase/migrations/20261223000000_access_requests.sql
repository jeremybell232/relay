-- "Request access", on a file you can't open (packages/server/src/access-requests.js).
create table if not exists public.access_requests (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(), -- asked, or last asked again
  answered_at timestamptz,
  answered_by uuid references auth.users (id) on delete set null,
  granted boolean
);
-- One open request per person per file.
create unique index if not exists access_requests_open on public.access_requests (project_id, user_id) where answered_at is null;
create index if not exists access_requests_by on public.access_requests (user_id, created_at desc);
-- Server only (no policies): nobody reads or writes this from a browser.
alter table public.access_requests enable row level security;
-- Being given access shows in your bell.
alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in ('comment', 'reply', 'tag', 'resolved', 'joined', 'granted'));
