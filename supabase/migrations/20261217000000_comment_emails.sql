-- Email for new comments and replies (apps/web/lib/comment-emails.ts): whether each
-- person wants them, and when each last got one about a thread, so a busy thread sends
-- one email per person every few minutes rather than one per reply.
alter table public.profiles add column if not exists comment_emails boolean not null default true;

create table if not exists public.comment_emails_sent (
  user_id uuid not null references auth.users (id) on delete cascade,
  project_id uuid not null references public.projects (id) on delete cascade,
  thread_id text not null,
  sent_at timestamptz not null default now(),
  primary key (user_id, project_id, thread_id)
);
-- Server only (no policies): nobody reads or writes this from a browser.
alter table public.comment_emails_sent enable row level security;
