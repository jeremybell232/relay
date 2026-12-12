-- Comment emails in batches (packages/server/src/comment-batches.js): one row for each
-- person who should hear about a comment, waiting (sent_at null) until it goes out in an
-- email with whatever else is new on that file. Replaces comment_emails_sent, which is
-- left in place for the version of the app running while this is applied.
create table if not exists public.comment_notices (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  project_id uuid not null references public.projects (id) on delete cascade,
  comment_id text not null,
  kind text not null check (kind in ('comment', 'reply', 'tag')),
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  unique (user_id, project_id, comment_id)
);
create index if not exists comment_notices_sent on public.comment_notices (sent_at) where sent_at is not null;
-- Server only (no policies): nobody reads or writes this from a browser.
alter table public.comment_notices enable row level security;
