-- Deleting a project from the projects page moves it to the trash first: it disappears
-- everywhere (canvas, API, capture) but can be restored until it's deleted for good.
alter table public.projects add column deleted_at timestamptz;
create index projects_deleted on public.projects (org_id) where deleted_at is not null;
