-- Who's in a file right now: a private Realtime channel per file, "here:<id>", for anyone
-- signed in who can open it, through its link too. Apart from "project:<id>", whose live
-- edits are for members. Only presence can be sent on it, never messages.
create or replace function public.can_be_here(topic text) returns boolean
language sql stable security definer set search_path = public as $$
  select case when topic ~ '^here:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then
    auth.uid() is not null and exists (
      select 1 from public.projects p
       where p.id = substr(topic, 6)::uuid and p.deleted_at is null
         and (p.link_access = 'view' or public.project_role_of(p.id, auth.uid()) is not null))
  else false end
$$;
drop policy if exists "see who is in a file" on realtime.messages;
create policy "see who is in a file" on realtime.messages for select to authenticated using (public.can_be_here(realtime.topic()));
drop policy if exists "be seen in a file" on realtime.messages;
create policy "be seen in a file" on realtime.messages for insert to authenticated with check (extension = 'presence' and public.can_be_here(realtime.topic()));
