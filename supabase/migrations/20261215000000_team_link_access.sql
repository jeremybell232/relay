-- A team's default for who a new file's link opens it for (see projects.link_access):
-- "invited" (people with access) or "view" (anyone with the link, to view). Owners and
-- admins set it in the team's settings; it applies to files made after that.
alter table public.orgs add column link_access text not null default 'invited' check (link_access in ('invited', 'view'));

create or replace function public.project_link_default() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  select o.link_access into new.link_access from public.orgs o where o.id = new.org_id;
  new.link_access := coalesce(new.link_access, 'invited');
  return new;
end $$;
create trigger projects_link_default before insert on public.projects for each row execute function public.project_link_default();
