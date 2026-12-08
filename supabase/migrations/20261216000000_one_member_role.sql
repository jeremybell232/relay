-- One role for people who work on files: editor (edits, comments and annotates).
-- Viewers ("commenter") become editors, in teams, on single files, and in open invites.
-- The enum value stays (enum values can't be dropped simply, and the web app uses it for
-- people who open a file by its link), but nothing gives it any more.
update public.memberships set role = 'editor' where role = 'commenter';
update public.project_members set role = 'editor' where role = 'commenter';
update public.invites set role = 'editor' where role = 'commenter' and accepted_at is null and declined_at is null;
