-- Capture tokens: let the relay toolbar on one website snap straight into one project,
-- with no relay CLI running. Made by the "Connect to relay" popup (app/capture/connect)
-- after the signed-in user picks a project; handed to that site's page with
-- postMessage. Each works for one project, from one origin, for 12 hours, and only
-- for capture (see packages/server/src/capture-tokens.js). Only hashes are kept.
create table public.capture_tokens (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  user_id uuid not null references auth.users (id) on delete cascade,
  project_id uuid not null references public.projects (id) on delete cascade,
  origin text not null check (origin ~ '^https?://[^/]+$'),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '12 hours',
  last_used_at timestamptz,
  revoked_at timestamptz
);
create index capture_tokens_user on public.capture_tokens (user_id);

-- Server only: browsers get no access at all.
alter table public.capture_tokens enable row level security;
