-- Sharing, like Figma: invite people to a team, or to one file (project) without the
-- rest of the team. Your role in a file is the higher of your team role and your role
-- on that file. "commenter" is shown as "can view".

-- People invited to one file. Never owners: a file's owners are its team's.
create table public.project_members (
  project_id uuid not null references public.projects (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role public.org_role not null default 'editor' check (role <> 'owner'),
  invited_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (project_id, user_id)
);
create index project_members_user on public.project_members (user_id);

-- Invites: to a team (project_id null) or to one of its files.
alter table public.invites add column project_id uuid references public.projects (id) on delete cascade;
alter table public.invites add column declined_at timestamptz;
alter table public.invites add constraint invites_project_role check (project_id is null or role <> 'owner');
create index invites_email on public.invites (lower(email)) where accepted_at is null and declined_at is null;
-- One open invite per person per team or file.
create unique index invites_open on public.invites (org_id, coalesce(project_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(email))
  where accepted_at is null and declined_at is null;

-- Anyone's role in a project: the more able of their team role and their file role
-- (the enum is ordered owner < editor < commenter, so least() is the more able).
create or replace function public.project_role_of(p uuid, u uuid) returns public.org_role
language sql stable security definer set search_path = public as $$
  select least(
    (select m.role from public.projects pr join public.memberships m on m.org_id = pr.org_id and m.user_id = u where pr.id = p),
    (select pm.role from public.project_members pm where pm.project_id = p and pm.user_id = u)
  )
$$;

create or replace function public.role_in_project(p uuid) returns public.org_role
language sql stable security definer set search_path = public as $$
  select public.project_role_of(p, auth.uid())
$$;

-- Files shared with you show up, with their team's name.
-- (The team check reads the row's own org_id, so a project you just made is visible
-- in the same statement, which insert … returning needs.)
create or replace function public.is_file_guest(p uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.project_members where project_id = p and user_id = auth.uid())
$$;
drop policy "members see projects" on public.projects;
create policy "members see projects" on public.projects for select using (public.role_in_org(org_id) is not null or public.is_file_guest(id));
create policy "guests see the teams of files shared with them" on public.orgs for select using (
  exists (select 1 from public.project_members pm join public.projects p on p.id = pm.project_id where p.org_id = orgs.id and pm.user_id = auth.uid())
);

alter table public.project_members enable row level security;
create policy "people on a file see who else is" on public.project_members for select using (public.role_in_project(project_id) is not null);
-- Writes to project_members and invites go through the web app (packages/server/src/sharing.js).
