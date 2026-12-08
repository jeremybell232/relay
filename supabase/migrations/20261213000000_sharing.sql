-- Sharing, like Figma: invite people to a team, or to one file (project) without the
-- rest of the team. Your role in a file is the higher of your team role and your role
-- on that file. Roles, most able first: owner, admin, editor, commenter ("can view",
-- and comment).

-- People invited to one file: editors or viewers. Owners and admins are the team's.
create table public.project_members (
  project_id uuid not null references public.projects (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role public.org_role not null default 'editor' check (role in ('editor', 'commenter')),
  invited_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (project_id, user_id)
);
create index project_members_user on public.project_members (user_id);

-- Invites: to a team (project_id null) or to one of its files.
alter table public.invites add column project_id uuid references public.projects (id) on delete cascade;
alter table public.invites add column declined_at timestamptz;
alter table public.invites add constraint invites_project_role check (project_id is null or role in ('editor', 'commenter'));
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

-- Admins do what owners do in a team's own tables (members and invites go through the web app).
drop policy "owners rename teams" on public.orgs;
create policy "owners and admins rename teams" on public.orgs for update using (public.role_in_org(id) in ('owner', 'admin'));
drop policy "owners see invites" on public.invites;
create policy "owners and admins see invites" on public.invites for select using (public.role_in_org(org_id) in ('owner', 'admin'));
drop policy "editors create projects" on public.projects;
create policy "editors create projects" on public.projects for insert with check (public.role_in_org(org_id) in ('owner', 'admin', 'editor'));
drop policy "editors rename projects" on public.projects;
create policy "editors rename projects" on public.projects for update using (public.role_in_org(org_id) in ('owner', 'admin', 'editor'));
drop policy "owners delete projects" on public.projects;
create policy "owners and admins delete projects" on public.projects for delete using (public.role_in_org(org_id) in ('owner', 'admin'));
