-- An admin role, like Figma's: between owner and editor. Admins can do what owners can
-- (manage members and invites, delete files for good) except make, change or remove
-- owners. On its own, since a new enum value can't be used in the transaction that adds it.
alter type public.org_role add value if not exists 'admin' before 'editor';
