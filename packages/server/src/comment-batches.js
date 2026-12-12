// Batching comment emails. Each person gets one email per file with everything new since
// the last, sent WAIT_MINUTES after the first comment in it. Being tagged doesn't wait:
// it goes at once, taking anything waiting along, unless a tag on that file already did
// in the last WAIT_MINUTES. The caller does the sending (apps/web/lib/comment-emails.ts).
//
// `db` is as in cloud-project.js.

export const WAIT_MINUTES = 10;
const SLACK_SECONDS = 30; // a delayed message may arrive a little early
const KEEP_DAYS = 30;

// One change at a time to a person's notices on a file.
const lock = (q, userId, projectId) => q("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`comment-notices:${userId}:${projectId}`]);

const take = (q, userId, projectId) =>
  q("update comment_notices set sent_at = now() where user_id = $1 and project_id = $2 and sent_at is null returning id, comment_id, kind", [userId, projectId]);

/**
 * Notes that someone should hear about these comments (what commentNotices gives).
 * `send`: notices to email now. `wait`: call sendBatch for them in WAIT_MINUTES.
 * @param {{ tx: Function }} db
 * @param {{ projectId: string, userId: string, notices: { commentId: string, kind: "comment" | "reply" | "tag" | "resolved" }[] }} what
 * @returns {Promise<{ send: { id: string, comment_id: string, kind: string }[], wait: boolean }>}
 */
export async function addNotices(db, { projectId, userId, notices }) {
  return db.tx(async (q) => {
    await lock(q, userId, projectId);
    await q("delete from comment_notices where user_id = $1 and sent_at < now() - make_interval(days => $2)", [userId, KEEP_DAYS]);
    // Something's waiting already, so its batch is on its way (unless it's long overdue:
    // then that message was lost, and this asks for another).
    const [{ waiting }] = await q(
      "select exists (select 1 from comment_notices where user_id = $1 and project_id = $2 and sent_at is null and created_at > now() - make_interval(mins => $3)) as waiting",
      [userId, projectId, WAIT_MINUTES + 5],
    );
    const [{ tagged }] = await q(
      "select exists (select 1 from comment_notices where user_id = $1 and project_id = $2 and kind = 'tag' and sent_at > now() - make_interval(mins => $3)) as tagged",
      [userId, projectId, WAIT_MINUTES],
    );
    let added = 0;
    let tag = false;
    for (const n of notices) {
      // An edit can tag someone in a comment they've heard about: that's news, once. A
      // thread can be reopened and resolved again.
      const rows = await q(
        `insert into comment_notices (user_id, project_id, comment_id, kind) values ($1, $2, $3, $4)
         on conflict (user_id, project_id, comment_id) do update set kind = excluded.kind, sent_at = null,
             created_at = case when comment_notices.sent_at is null then comment_notices.created_at else now() end
           where (excluded.kind = 'tag' and comment_notices.kind <> 'tag') or (excluded.kind = 'resolved' and comment_notices.sent_at is not null)
         returning 1`,
        [userId, projectId, n.commentId, n.kind],
      );
      added += rows.length;
      if (rows.length && n.kind === "tag") tag = true;
    }
    if (tag && !tagged) return { send: await take(q, userId, projectId), wait: false };
    return { send: [], wait: added > 0 && !waiting };
  });
}

// The batch to send now, if it's time (nothing's due when a tag already took them along,
// or what's waiting came later and has its own message coming). `force`: whatever's there.
export async function dueNotices(db, { projectId, userId, force = false }) {
  return db.tx(async (q) => {
    await lock(q, userId, projectId);
    const [{ due }] = await q(
      "select exists (select 1 from comment_notices where user_id = $1 and project_id = $2 and sent_at is null and created_at <= now() - make_interval(secs => $3)) as due",
      [userId, projectId, force ? 0 : WAIT_MINUTES * 60 - SLACK_SECONDS],
    );
    return due ? take(q, userId, projectId) : [];
  });
}

// The email didn't go: they're waiting again.
export const returnNotices = (db, rows) => db.tx((q) => q("update comment_notices set sent_at = null where id::text = any($1::text[])", [rows.map((r) => String(r.id))]));
