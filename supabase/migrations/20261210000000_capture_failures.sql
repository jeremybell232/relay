-- Snaps that failed, reported by the toolbar (website snippet or extension), so we
-- hear about sites relay can't capture. Only what helps fix it: where it failed, the
-- error, the site's host (never the page's address or content), the size, and the
-- extension's version. Read with the service key; nobody else can see these.
create table public.capture_failures (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  user_id uuid references auth.users (id) on delete set null,
  project_id uuid references public.projects (id) on delete set null,
  source text not null check (source in ('extension', 'snippet')),
  version text,
  stage text not null,
  message text not null,
  host text,
  bytes integer
);
create index capture_failures_recent on public.capture_failures (created_at desc);
alter table public.capture_failures enable row level security; -- no policies: server only
