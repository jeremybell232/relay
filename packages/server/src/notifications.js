// The bell on the projects page: new comments, replies, tags and resolved threads (who
// hears about one is commentNotices' to say, as for the emails), people accepting
// your invites, and being given access you asked for. Rows only point at things; `listNotifications` looks them up, and leaves
// out what's been deleted or what you can't open any more. `db` is as in cloud-project.js.

import { commentNotices } from "./cloud-project.js";

const KEEP_DAYS = 90;
const MOST = 100;
const parse = (s) => (typeof s === "string" ? JSON.parse(s) : s) || {};

/** Notes what these accepted ops are news of, for everyone who should hear. */
export async function notifyComments(db, { projectId, entries }) {
  if (!entries.some((e) => e.resolved || (e.op.entity === "comments" && (e.op.kind === "create" || e.tagged)))) return;
  await db.tx(async (q) => {
    const [p] = await q("select state, created_by, link_access from projects where id = $1 and deleted_at is null", [projectId]);
    if (!p) return;
    const state = parse(p.state);
    // With only the file's link, you have to have commented here already: a tag can't reach just anyone.
    const here = p.link_access === "view" ? [...Object.values(state.threads || {}), ...Object.values(state.comments || {})].map((x) => x.author).filter(Boolean) : [];
    for (const n of commentNotices(state, entries, { creator: p.created_by })) {
      // A new comment's own time, so reading its thread (comment-reads.js) reads this too.
      const at = n.isResolved || n.isEdit ? new Date().toISOString() : state.comments[n.commentId].createdAt;
      const add = (ids, kind) =>
        ids.length &&
        q(
          `insert into notifications (user_id, project_id, kind, ref, created_at)
             select pr.id, $1, $2, $3, $4::text::timestamptz from profiles pr
              where pr.id::text = any($5::text[]) and (project_role_of($1, pr.id) is not null or pr.id::text = any($6::text[]))
           on conflict (user_id, coalesce(project_id, '00000000-0000-0000-0000-000000000000'::uuid), ref)
             do update set kind = excluded.kind, created_at = excluded.created_at, read_at = null
             where excluded.kind = 'resolved' or (excluded.kind = 'tag' and notifications.kind <> 'tag')`,
          [projectId, kind, n.commentId, at, ids, here],
        );
      await add(n.to, n.isResolved ? "resolved" : n.isReply ? "reply" : "comment");
      await add(n.tagged, "tag");
    }
    await q("delete from notifications where project_id = $1 and created_at < now() - make_interval(days => $2)", [projectId, KEEP_DAYS]);
  });
}

/** Someone accepted an invite: tells whoever sent it. In the accepting transaction. */
export const notifyJoined = (q, { invite, userId }) =>
  invite.invited_by && invite.invited_by !== userId
    ? q(
        `insert into notifications (user_id, project_id, org_id, kind, ref, actor) values ($1, $2, $3, 'joined', $4, $5) on conflict do nothing`,
        [invite.invited_by, invite.project_id, invite.org_id, String(invite.id), userId],
      )
    : [];

/**
 * A person's notifications, newest first.
 * @returns {Promise<{ id: string, kind: string, at: string, unread: boolean, actorId: string, name: string, email: string, teamId: string, team: string, projectId: string | null, file: string | null, threadId: string | null, yours: boolean, role: string | null }[]>}
 */
export const listNotifications = (db, { userId }) =>
  db.tx(async (q) => {
    const rows = await q(
      `select n.id, n.kind, n.ref, n.actor, n.created_at, n.read_at, n.project_id, p.name as file, o.id as team_id, o.name as team, i.role
         from notifications n
         left join projects p on p.id = n.project_id
         join orgs o on o.id = coalesce(p.org_id, n.org_id)
         left join invites i on n.kind = 'joined' and i.id::text = n.ref
        where n.user_id = $1
          and case when n.project_id is null
                then exists (select 1 from memberships m where m.org_id = n.org_id and m.user_id = $1)
                else p.deleted_at is null and (p.link_access = 'view' or project_role_of(p.id, $1) is not null) end
        order by n.created_at desc, n.id desc limit $2`,
      [userId, MOST],
    );
    // Each file's comments and threads, once.
    const files = new Map();
    for (const id of new Set(rows.filter((r) => r.kind !== "joined" && r.kind !== "granted").map((r) => r.project_id))) {
      const [f] = await q(
        `select p.state->'comments' as comments, p.state->'threads' as threads, r.threads as reads, r.since
           from projects p left join comment_reads r on r.project_id = p.id and r.user_id = $2 where p.id = $1`,
        [id, userId],
      );
      files.set(id, { comments: parse(f?.comments), threads: parse(f?.threads), reads: parse(f?.reads), since: f?.since ? new Date(f.since).toISOString() : "" });
    }
    const out = [];
    for (const r of rows) {
      const at = new Date(r.created_at).toISOString();
      const item = { id: String(r.id), kind: r.kind, at, unread: !r.read_at, actorId: r.actor, teamId: r.team_id, team: r.team, projectId: r.project_id, file: r.file, threadId: null, yours: false, role: r.role };
      if (files.has(r.project_id) && r.kind !== "joined" && r.kind !== "granted") {
        const f = files.get(r.project_id);
        const c = r.kind === "resolved" ? null : f.comments[r.ref];
        const t = f.threads[r.kind === "resolved" ? r.ref.slice("resolved:".length) : c?.threadId];
        if (!t || t.deleted || (r.kind === "resolved" ? !t.resolved || t.resolvedBy === userId : c.deleted)) continue;
        Object.assign(item, { threadId: t.id, actorId: c ? c.author : t.resolvedBy, yours: t.author === userId });
        if (c && (f.reads[t.id] ?? f.since) >= at) item.unread = false; // read in the file
      }
      out.push(item);
    }
    const people = new Map(
      (await q("select id, coalesce(nullif(name, ''), split_part(email, '@', 1)) as name, email from profiles where id::text = any($1::text[])", [out.map((i) => i.actorId).filter(Boolean)])).map((p) => [p.id, p]),
    );
    return out.map((i) => ({ ...i, name: people.get(i.actorId)?.name || "Someone", email: people.get(i.actorId)?.email || "" }));
  });

/** Marks these read (your own only), or all of them without `ids`. */
export const readNotifications = (db, { userId, ids = null }) =>
  db.tx((q) =>
    q("update notifications set read_at = now() where user_id = $1 and read_at is null and ($2::text[] is null or id::text = any($2::text[]))", [userId, ids && ids.map(String).slice(0, 500)]),
  );
