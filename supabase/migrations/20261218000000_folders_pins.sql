-- Folders on the projects page: a team's files in folders, which can hold folders too.
create table public.folders (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.orgs (id) on delete cascade,
  parent_id uuid, -- null: at the top, in the team's Files
  name text not null check (length(name) between 1 and 80),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (id, org_id),
  check (parent_id <> id),
  -- A folder, and what's in it, are always the same team's. Deleting one never takes
  -- its contents along (the app moves them up a level first: packages/server/src/folders.js).
  foreign key (parent_id, org_id) references public.folders (id, org_id) on delete set null (parent_id)
);
create index folders_org on public.folders (org_id);
create index folders_parent on public.folders (parent_id);

alter table public.projects add column folder_id uuid;
alter table public.projects add constraint projects_folder
  foreign key (folder_id, org_id) references public.folders (id, org_id) on delete set null (folder_id);
create index projects_folder_id on public.projects (folder_id);

-- Files pinned to your own sidebar.
create table public.pins (
  user_id uuid not null references auth.users (id) on delete cascade,
  project_id uuid not null references public.projects (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, project_id)
);
create index pins_project on public.pins (project_id);

-- Both are written through the web app, which checks roles.
alter table public.folders enable row level security;
alter table public.pins enable row level security;
create policy "members see the team's folders" on public.folders for select using (public.role_in_org(org_id) is not null);
create policy "see your own pins" on public.pins for select using (user_id = auth.uid());
