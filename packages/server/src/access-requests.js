// Asking for access to a file you can't open. Whoever made the file (while they can still
// edit it) and its team's owners and admins hear about it; anyone who can edit the file can
// answer, as with invites. Each function takes a query function (one transaction).
//
// Someone without access learns nothing here: asking about a file that isn't there looks
// the same as asking about one that is.

const fail = (status, message) => Object.assign(new Error(message), { status });
const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const A_DAY = 20; // requests one person can make in a day
const NAME = "coalesce(nullif(u.name, ''), split_part(u.email, '@', 1))";
// Those who hear about requests for file p: $-free, for a profile row `who`.
const HEARS = `(project_role_of(p.id, who.id) in ('owner', 'admin') or (who.id = p.created_by and project_role_of(p.id, who.id) = 'editor'))`;

/** Whether you've asked lately (and it's unanswered, or was turned down): then there's no asking again for a day. */
export async function hasAsked(q, { projectId, userId }) {
  if (!ID.test(String(projectId))) return false;
  const [r] = await q(
    `select 1 from access_requests where project_id = $1 and user_id = $2 and granted is not true
        and coalesce(answered_at, created_at) > now() - interval '1 day' limit 1`,
    [projectId, userId],
  );
  return !!r;
}

/**
 * Asks for access. Gives what to tell people, or null when there's nobody to tell (no such
 * file, you can open it already, or you've just asked).
 * @returns {Promise<null | { file: string, name: string, email: string, to: { id: string, email: string }[] }>}
 */
export async function requestAccess(q, { projectId, userId }) {
  if (!ID.test(String(projectId))) return null;
  const [{ n }] = await q("select count(*)::int as n from access_requests where user_id = $1 and created_at > now() - interval '1 day'", [userId]);
  if (n >= A_DAY) throw fail(429, "You've asked for a lot of files today. Try again tomorrow.");
  const [p] = await q("select name, project_role_of(id, $2) as role from projects where id = $1 and deleted_at is null", [projectId, userId]);
  if (!p || p.role || (await hasAsked(q, { projectId, userId }))) return null;
  await q(
    `insert into access_requests (project_id, user_id) values ($1, $2)
     on conflict (project_id, user_id) where answered_at is null do update set created_at = now()`,
    [projectId, userId],
  );
  const [me] = await q(`select ${NAME} as name, u.email from profiles u where u.id = $1`, [userId]);
  const to = await q(`select who.id, who.email from projects p join profiles who on ${HEARS} where p.id = $1 and who.email is not null`, [projectId]);
  return { file: p.name, name: me?.name || "Someone", email: me?.email || "", to };
}

const OPEN = `select r.id, r.created_at as at, ${NAME} as name, u.email, p.id as "projectId", p.name as file, p.org_id as "teamId"
                from access_requests r join projects p on p.id = r.project_id join profiles u on u.id = r.user_id`;
const STILL = "r.answered_at is null and p.deleted_at is null and project_role_of(p.id, r.user_id) is null";

/** Open requests this person hears about, newest first (for their bell). */
export const requestsFor = (q, userId) => q(`${OPEN} join profiles who on who.id = $1 and ${HEARS} where ${STILL} order by r.created_at desc limit 50`, [userId]);

/** Open requests for one file (for its Share dialog; the caller checks they can edit it). */
export const requestsOn = (q, projectId) => q(`${OPEN} where r.project_id = $1 and ${STILL} order by r.created_at`, [projectId]);

/** Gives access (to edit, as invites do) or turns it down. Returns who asked, and for what. */
export async function answerRequest(q, { requestId, userId, yes }) {
  if (!ID.test(String(requestId))) throw fail(404, "No such request");
  const [r] = await q("select * from access_requests where id = $1 for update", [requestId]);
  const [p] = r ? await q("select name, project_role_of(id, $2) as role from projects where id = $1 and deleted_at is null", [r.project_id, userId]) : [];
  if (!p || !["owner", "admin", "editor"].includes(p.role)) throw fail(404, "No such request");
  if (r.answered_at) throw fail(409, "Someone has already answered that request");
  await q("update access_requests set answered_at = now(), answered_by = $2, granted = $3 where id = $1", [requestId, userId, !!yes]);
  if (yes) {
    await q(
      `insert into project_members (project_id, user_id, role, invited_by) values ($1, $2, 'editor', $3)
       on conflict (project_id, user_id) do update set role = least(project_members.role, excluded.role)`,
      [r.project_id, r.user_id, userId],
    );
    await q("insert into notifications (user_id, project_id, kind, ref, actor) values ($1, $2, 'granted', $3, $4) on conflict do nothing", [r.user_id, r.project_id, r.id, userId]);
  }
  const [who] = await q("select email from profiles where id = $1", [r.user_id]);
  const [me] = await q(`select ${NAME} as name from profiles u where u.id = $1`, [userId]);
  return { projectId: r.project_id, file: p.name, email: who?.email || "", by: me?.name || "Someone", granted: !!yes };
}
