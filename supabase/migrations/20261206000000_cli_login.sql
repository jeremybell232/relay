-- relay login: the browser approves a sign-in for the CLI on this computer and hands
-- it a one-time code (via a redirect to 127.0.0.1); the CLI swaps the code, plus the
-- secret only it knows (PKCE), for an API token. Only hashes are stored.
create table public.cli_login_codes (
  code_hash text primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  challenge text not null,          -- sha256(verifier), base64url
  name text not null,               -- what the token will be called, e.g. "relay CLI on studio-mac"
  expires_at timestamptz not null default now() + interval '5 minutes'
);
-- Server only: row-level security on, and no policies.
alter table public.cli_login_codes enable row level security;
