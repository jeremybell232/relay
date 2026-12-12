// Which comments each person has read (supabase/migrations/…_comment_reads.sql). `db` is
// as in cloud-project.js.

const iso = (d) => (d ? new Date(d).toISOString() : null);

/**
 * @param {{ tx: Function }} db
 * @param {{ projectId: string, userId: string }} who
 * @returns {Promise<{ since: string | null, threads: Record<string, string> }>}
 */
export const readsOf = (db, { projectId, userId }) =>
  db.tx(async (q) => {
    const [row] = await q("select threads, since from comment_reads where user_id = $1 and project_id = $2", [userId, projectId]);
    return { since: iso(row?.since), threads: row?.threads || {} };
  });

// Only thread ids and times are kept, whatever's sent.
/** @param {{ tx: Function }} db @param {{ projectId: string, userId: string, threads: any }} what */
export async function markRead(db, { projectId, userId, threads }) {
  const clean = {};
  for (const [id, at] of Object.entries(threads && typeof threads === "object" ? threads : {}).slice(0, 1000))
    if (/^[\w-]{1,64}$/.test(id) && (at === "" || (typeof at === "string" && at.length <= 30 && !isNaN(Date.parse(at))))) clean[id] = at && iso(at);
  if (!Object.keys(clean).length) return;
  await db.tx((q) =>
    q(
      `insert into comment_reads (user_id, project_id, threads) values ($1, $2, $3::text::jsonb)
       on conflict (user_id, project_id) do update set threads = comment_reads.threads || $3::text::jsonb`,
      [userId, projectId, JSON.stringify(clean)],
    ),
  );
}
