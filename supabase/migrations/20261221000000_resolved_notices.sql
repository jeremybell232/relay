-- People in a comment thread hear when someone resolves it: another kind of notice,
-- with "resolved:<thread id>" as its comment_id.
alter table public.comment_notices drop constraint if exists comment_notices_kind_check;
alter table public.comment_notices add constraint comment_notices_kind_check check (kind in ('comment', 'reply', 'tag', 'resolved'));
