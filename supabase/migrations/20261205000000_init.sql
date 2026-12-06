-- Relay's cloud schema: teams (orgs), projects, the project state and its op log,
-- snapshots (files live in Storage), per-user view prefs, and API tokens for the CLI.
--
-- Writes to project state never come straight from browsers: they go through the web
-- app's API, which checks the role, applies ops in one order (packages/core) inside a
-- transaction, and broadcasts them. Browsers read what they're a member of (RLS).


-- ---------------------------------------------------------------- people and teams

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text,
  name text,
  created_at timestamptz not null default now()
);

create table public.orgs (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 80),
  slug text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,39}$'),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

create type public.org_role as enum ('owner', 'editor', 'commenter');

create table public.memberships (
  org_id uuid not null references public.orgs (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role public.org_role not null default 'editor',
  created_at timestamptz not null default now(),
  primary key (org_id, user_id)
);
create index memberships_user on public.memberships (user_id);

create table public.invites (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.orgs (id) on delete cascade,
  email text not null,
  role public.org_role not null default 'editor',
  token_hash text not null unique,
  invited_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  accepted_at timestamptz
);

-- ---------------------------------------------------------------- projects

create table public.projects (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.orgs (id) on delete cascade,
  name text not null check (length(name) between 1 and 120),
  -- The project's pages, placements, annotations and settings (packages/core state,
  -- version 3), and the sequence number of the last op applied to it.
  state jsonb not null default '{"version":3,"project":{},"pages":{},"placements":{},"snapshots":{},"annotations":{}}',
  seq bigint not null default 0,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index projects_org on public.projects (org_id);

-- Every accepted op, in order. Clients that missed some catch up from here.
create table public.ops (
  project_id uuid not null references public.projects (id) on delete cascade,
  seq bigint not null,
  op_id text not null,
  user_id uuid references auth.users (id) on delete set null,
  op jsonb not null,
  created_at timestamptz not null default now(),
  primary key (project_id, seq),
  unique (project_id, op_id)
);

-- Captured snapshots. The content never changes; its files are in the "snapshots"
-- Storage bucket at <org>/<sha256>.html and .webp (shared by copies).
create table public.snapshots (
  project_id uuid not null references public.projects (id) on delete cascade,
  id text not null check (id ~ '^[a-z0-9-]{1,64}$'),
  label text not null default '',
  meta jsonb not null default '{}', -- url, title, viewport, scroll, docHeight, pageHeight, preview, createdAt
  html_sha text not null,
  picture_sha text,
  page_hint text, -- the page the toolbar sent it to
  deleted_at timestamptz,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (project_id, id)
);

-- Where each person last was in a project (not shared).
create table public.user_project_prefs (
  user_id uuid not null references auth.users (id) on delete cascade,
  project_id uuid not null references public.projects (id) on delete cascade,
  active_page text,
  cameras jsonb not null default '{}',
  updated_at timestamptz not null default now(),
  primary key (user_id, project_id)
);

-- Tokens for the CLI and the desktop app (relay login). Only a hash is stored.
create table public.api_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null default 'relay CLI',
  token_hash text not null unique,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);

-- ---------------------------------------------------------------- helpers

create or replace function public.role_in_org(o uuid) returns public.org_role
language sql stable security definer set search_path = public as $$
  select role from public.memberships where org_id = o and user_id = auth.uid()
$$;

create or replace function public.role_in_project(p uuid) returns public.org_role
language sql stable security definer set search_path = public as $$
  select m.role from public.projects pr join public.memberships m on m.org_id = pr.org_id
  where pr.id = p and m.user_id = auth.uid()
$$;

-- A profile for every new account.
create or replace function public.on_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email, name)
  values (new.id, new.email, coalesce(new.raw_user_meta_data->>'name', split_part(new.email, '@', 1)))
  on conflict (id) do nothing;
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.on_new_user();

-- Creating a team makes you its owner.
create or replace function public.create_org(org_name text, org_slug text) returns public.orgs
language plpgsql security definer set search_path = public as $$
declare o public.orgs;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  insert into public.orgs (name, slug, created_by) values (org_name, org_slug, auth.uid()) returning * into o;
  insert into public.memberships (org_id, user_id, role) values (o.id, auth.uid(), 'owner');
  return o;
end $$;

-- ---------------------------------------------------------------- row-level security
-- Reads: what you're a member of. Writes to state, ops and snapshots: server only.

alter table public.profiles enable row level security;
alter table public.orgs enable row level security;
alter table public.memberships enable row level security;
alter table public.invites enable row level security;
alter table public.projects enable row level security;
alter table public.ops enable row level security;
alter table public.snapshots enable row level security;
alter table public.user_project_prefs enable row level security;
alter table public.api_tokens enable row level security;

create policy "see yourself and teammates" on public.profiles for select using (
  id = auth.uid() or exists (
    select 1 from public.memberships a join public.memberships b on a.org_id = b.org_id
    where a.user_id = auth.uid() and b.user_id = profiles.id));
create policy "edit yourself" on public.profiles for update using (id = auth.uid());

create policy "members see their teams" on public.orgs for select using (public.role_in_org(id) is not null);
create policy "owners rename teams" on public.orgs for update using (public.role_in_org(id) = 'owner');

create policy "members see the team's members" on public.memberships for select using (public.role_in_org(org_id) is not null);
create policy "owners manage members" on public.memberships for all using (public.role_in_org(org_id) = 'owner');

create policy "owners see invites" on public.invites for select using (public.role_in_org(org_id) = 'owner');

create policy "members see projects" on public.projects for select using (public.role_in_org(org_id) is not null);
create policy "editors create projects" on public.projects for insert with check (public.role_in_org(org_id) in ('owner', 'editor'));
create policy "editors rename projects" on public.projects for update using (public.role_in_org(org_id) in ('owner', 'editor'));
create policy "owners delete projects" on public.projects for delete using (public.role_in_org(org_id) = 'owner');

create policy "members read ops" on public.ops for select using (public.role_in_project(project_id) is not null);
create policy "members read snapshots" on public.snapshots for select using (public.role_in_project(project_id) is not null);

create policy "own prefs" on public.user_project_prefs for all using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "own tokens" on public.api_tokens for select using (user_id = auth.uid());
create policy "revoke own tokens" on public.api_tokens for update using (user_id = auth.uid());

-- ---------------------------------------------------------------- realtime
-- Live ops go out on a private broadcast channel per project, "project:<id>". Only the
-- project's members may listen; only the server sends.

create policy "members listen to their projects" on realtime.messages for select to authenticated using (
  realtime.topic() like 'project:%'
  and public.role_in_project(nullif(split_part(realtime.topic(), ':', 2), '')::uuid) is not null
);

-- ---------------------------------------------------------------- storage
-- Snapshot files. Private: read through the web app (which adds a strict CSP) or
-- signed URLs; written through signed upload URLs the server hands out.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('snapshots', 'snapshots', false, 26214400, array['text/html', 'image/webp'])
on conflict (id) do nothing;
