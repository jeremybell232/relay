// Folders on the projects page, and files pinned to your sidebar. Each takes a query
// function (one transaction) and checks the caller's role itself, like project-files.js.
// Folders are the team's: its owners, admins and editors arrange them. Pins are your own.

const fail = (status, message) => Object.assign(new Error(message), { status });
const ID = /^[0-9a-f-]{36}$/;
const canEdit = (role) => role === "owner" || role === "admin" || role === "editor";

async function teamEditor(q, orgId, userId) {
  const [m] = ID.test(String(orgId)) ? await q("select role from memberships where org_id = $1 and user_id = $2", [orgId, userId]) : [];
  if (!m) throw fail(404, "No such team");
  if (!canEdit(m.role)) throw fail(403, "Only the team's editors can organize files");
}

/** A folder the caller may change. */
async function folderFor(q, folderId, userId) {
  const [f] = ID.test(String(folderId))
    ? await q("select f.id, f.org_id, f.parent_id, f.name, m.role from folders f join memberships m on m.org_id = f.org_id and m.user_id = $2 where f.id = $1", [folderId, userId])
    : [];
  if (!f) throw fail(404, "No such folder");
  if (!canEdit(f.role)) throw fail(403, "Only the team's editors can organize files");
  return f;
}

/** Where something goes: a folder of the same team, or null for the top. */
async function destination(q, folderId, orgId) {
  if (folderId == null) return null;
  const [f] = ID.test(String(folderId)) ? await q("select id from folders where id = $1 and org_id = $2", [folderId, orgId]) : [];
  if (!f) throw fail(404, "No such folder");
  return f.id;
}

const cleanName = (name) => {
  const clean = String(name ?? "").replace(/\s+/g, " ").trim().slice(0, 80).trim();
  if (!clean) throw fail(400, "A folder needs a name");
  return clean;
};

// One change to a team's folders at a time: two moves at once could otherwise put two
// folders inside each other.
const lockFolders = (q, orgId) => q("select id from orgs where id = $1 for update", [orgId]);

/** Makes a folder, and returns its id. */
export async function createFolder(q, { orgId, parentId, userId, name }) {
  const clean = cleanName(name);
  await teamEditor(q, orgId, userId);
  const parent = await destination(q, parentId, orgId);
  const [f] = await q("insert into folders (org_id, parent_id, name, created_by) values ($1, $2, $3, $4) returning id", [orgId, parent, clean, userId]);
  return f.id;
}

/** Renames a folder. Returns the name it was given. */
export async function renameFolder(q, { folderId, userId, name }) {
  const clean = cleanName(name);
  await folderFor(q, folderId, userId);
  await q("update folders set name = $2 where id = $1", [folderId, clean]);
  return clean;
}

/** Moves a folder, with everything in it, into another (or to the top: null). */
export async function moveFolder(q, { folderId, parentId, userId }) {
  const f = await folderFor(q, folderId, userId);
  await lockFolders(q, f.org_id);
  const parent = await destination(q, parentId, f.org_id);
  if (parent) {
    const up = await q(
      `with recursive up as (
         select id, parent_id from folders where id = $1
         union select f.id, f.parent_id from folders f join up on f.id = up.parent_id
       ) select id from up`,
      [parent],
    );
    if (up.some((r) => r.id === f.id)) throw fail(409, "A folder can't go inside itself");
  }
  await q("update folders set parent_id = $2 where id = $1", [folderId, parent]);
}

/** Deletes a folder. What's in it isn't deleted: it moves up to where the folder was. */
export async function deleteFolder(q, { folderId, userId }) {
  const { org_id } = await folderFor(q, folderId, userId);
  await lockFolders(q, org_id);
  const f = await folderFor(q, folderId, userId); // where it is now, with the lock held
  await q("update folders set parent_id = $2 where parent_id = $1", [folderId, f.parent_id]);
  await q("update projects set folder_id = $2 where folder_id = $1", [folderId, f.parent_id]);
  await q("delete from folders where id = $1", [folderId]);
}

/** Puts a file in a folder of its team (or at the top: null). */
export async function moveProject(q, { projectId, folderId, userId }) {
  const [p] = ID.test(String(projectId)) ? await q("select org_id, deleted_at, project_role_of(id, $2) as role from projects where id = $1", [projectId, userId]) : [];
  if (!p?.role || p.deleted_at) throw fail(404, "No such project");
  const [m] = await q("select role from memberships where org_id = $1 and user_id = $2", [p.org_id, userId]);
  if (!canEdit(m?.role)) throw fail(403, "Only the team's editors can organize files");
  await q("update projects set folder_id = $2 where id = $1", [projectId, await destination(q, folderId, p.org_id)]);
}

/** Pins a file to the caller's sidebar, or takes it off. */
export async function pinProject(q, { projectId, userId, on }) {
  if (!ID.test(String(projectId))) throw fail(404, "No such project");
  if (!on) return void (await q("delete from pins where user_id = $1 and project_id = $2", [userId, projectId]));
  const [p] = await q("select project_role_of(id, $2) as role from projects where id = $1 and deleted_at is null", [projectId, userId]);
  if (!p?.role) throw fail(404, "No such project");
  await q("insert into pins (user_id, project_id) values ($1, $2) on conflict do nothing", [userId, projectId]);
}

/**
 * Takes a file shared with the caller off their projects page, or puts it back. Their
 * access stays. Only for files shared on their own: a team's files belong on its page.
 */
export async function hideProject(q, { projectId, userId, on }) {
  if (!ID.test(String(projectId))) throw fail(404, "No such project");
  if (!on) return void (await q("delete from hidden_files where user_id = $1 and project_id = $2", [userId, projectId]));
  const [share] = await q("select 1 from project_members where project_id = $1 and user_id = $2", [projectId, userId]);
  if (!share) throw fail(404, "That file isn't shared with you");
  await q("insert into hidden_files (project_id, user_id) values ($1, $2) on conflict do nothing", [projectId, userId]);
}

/** The ids of files the caller has removed from view. */
export const hiddenProjects = async (q, userId) => (await q("select project_id from hidden_files where user_id = $1", [userId])).map((r) => r.project_id);

/**
 * For the projects page: the folders of teams the caller is in, which folder each file is
 * in ({ [projectId]: folderId }), and the caller's pins, oldest first.
 */
export async function organization(q, userId) {
  const folders = await q(
    `select f.id, f.org_id, f.parent_id, f.name, f.created_at from folders f
       join memberships m on m.org_id = f.org_id and m.user_id = $1 order by lower(f.name), f.created_at`,
    [userId],
  );
  const placed = await q(
    `select p.id, p.folder_id from projects p join memberships m on m.org_id = p.org_id and m.user_id = $1 where p.folder_id is not null`,
    [userId],
  );
  const pins = await q("select project_id from pins where user_id = $1 order by created_at, project_id", [userId]);
  return { folders, folderOf: Object.fromEntries(placed.map((r) => [r.id, r.folder_id])), pins: pins.map((r) => r.project_id) };
}
