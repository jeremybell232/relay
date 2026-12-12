// Projects as files on the projects page: duplicate, move to the trash, restore, and
// delete for good. Each takes a query function (one transaction) and checks the caller's
// role in the project's team itself, like the rest of the server code.

const fail = (status, message) => Object.assign(new Error(message), { status });
const ID = /^[0-9a-f-]{36}$/;

/**
 * The caller's role in the project's team (null for someone it was shared with on its
 * own), their role in the file itself, and whether it's in the trash.
 */
async function fileRole(q, projectId, userId) {
  if (!ID.test(String(projectId))) throw fail(404, "No such project");
  const [row] = await q(
    `select m.role, project_role_of(p.id, $2) as file_role, p.org_id, p.name, p.deleted_at
       from projects p left join memberships m on m.org_id = p.org_id and m.user_id = $2
      where p.id = $1`,
    [projectId, userId],
  );
  if (!row?.file_role) throw fail(404, "No such project"); // no access reads the same as not there
  return row;
}
const canEdit = (role) => role === "owner" || role === "admin" || role === "editor";

/**
 * A copy of a project in the same team and folder: its pages, layout and annotations, and its
 * snapshots (rows only: the files are stored once per team and shared). Returns the
 * new project's id.
 */
export async function duplicateProject(q, { projectId, userId }) {
  const p = await fileRole(q, projectId, userId);
  if (!canEdit(p.role)) throw fail(403, "Only the team's editors can duplicate files");
  if (p.deleted_at) throw fail(404, "No such project");
  const name = `${p.name} (copy)`.slice(0, 120);
  const [copy] = await q(
    `insert into projects (org_id, folder_id, name, state, seq, created_by)
     select org_id, folder_id, $2, state, 0, $3 from projects where id = $1
     returning id`,
    [projectId, name, userId],
  );
  await q(
    `insert into snapshots (project_id, id, label, meta, html_sha, picture_sha, page_hint, deleted_at, created_by, created_at)
     select $2, id, label, meta, html_sha, picture_sha, page_hint, deleted_at, created_by, created_at
       from snapshots where project_id = $1`,
    [projectId, copy.id],
  );
  return copy.id;
}

/** Renames a project (editors). Returns the name it was given. */
export async function renameProject(q, { projectId, userId, name }) {
  const clean = String(name ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
  if (!clean) throw fail(400, "A file needs a name");
  const p = await fileRole(q, projectId, userId);
  if (!canEdit(p.file_role)) throw fail(403, "Only editors can rename files");
  if (p.deleted_at) throw fail(404, "No such project");
  await q("update projects set name = $2, updated_at = now() where id = $1", [projectId, clean]);
  return clean;
}

/** Moves a project to the trash (editors), or back out of it. */
export async function trashProject(q, { projectId, userId, restore = false }) {
  const p = await fileRole(q, projectId, userId);
  if (!canEdit(p.role)) throw fail(403, restore ? "Only the team's editors can restore files" : "Only the team's editors can delete files");
  await q(`update projects set deleted_at = ${restore ? "null" : "now()"} where id = $1`, [projectId]);
}

/** Deletes a project in the trash for good, with its snapshots and history (owners and admins). */
export async function deleteProjectForever(q, { projectId, userId }) {
  const p = await fileRole(q, projectId, userId);
  if (p.role !== "owner" && p.role !== "admin") throw fail(403, "Only the team's owners and admins can delete files for good");
  if (!p.deleted_at) throw fail(409, "Move it to the trash first");
  await q("delete from projects where id = $1", [projectId]);
}
