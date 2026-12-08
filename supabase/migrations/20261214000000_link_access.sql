-- Who a file's link opens it for: only people with access ("invited"), or anyone with
-- the link, to view ("view"), signed in or not. Viewers through the link see the
-- canvas, its snapshots, annotations and notes, and can't change anything. The web
-- app serves them (lib/access.ts readAccess); row-level security is unchanged.
alter table public.projects add column link_access text not null default 'invited' check (link_access in ('invited', 'view'));
