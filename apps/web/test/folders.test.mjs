import { test } from "node:test";
import assert from "node:assert/strict";
import { freshDb, addUser } from "./pg.mjs";
import { createFolder, deleteFolder, moveFolder, moveProject, hiddenProjects, hideProject, organization, pinProject, renameFolder } from "../../../packages/server/src/folders.js";
import { duplicateProject, trashProject } from "../../../packages/server/src/project-files.js";

async function setup() {
  const db = await freshDb();
  const alice = await addUser(db, "alice@example.com"); // owner
  const bob = await addUser(db, "bob@example.com"); // editor
  const carol = await addUser(db, "carol@example.com"); // commenter
  const eve = await addUser(db, "eve@example.com"); // owner of another team
  const gil = await addUser(db, "gil@example.com"); // has one file shared with them
  const org = (await db.as(alice, (q) => q("select * from create_org('Design', 'design')")))[0].id;
  const other = (await db.as(eve, (q) => q("select * from create_org('Other', 'other')")))[0].id;
  await db.q("insert into memberships (org_id, user_id, role) values ($1, $2, 'editor'), ($1, $3, 'commenter')", [org, bob, carol]);
  const [{ id: file }] = await db.q("insert into projects (org_id, name) values ($1, 'Checkout') returning id", [org]);
  await db.q("insert into project_members (project_id, user_id, role) values ($1, $2, 'editor')", [file, gil]);
  const make = (name, parentId = null, userId = bob) => db.tx((q) => createFolder(q, { orgId: org, parentId, userId, name }));
  const folderOf = async (id) => (await db.q("select folder_id from projects where id = $1", [id]))[0].folder_id;
  const parentOf = async (id) => (await db.q("select parent_id from folders where id = $1", [id]))[0]?.parent_id;
  return { db, alice, bob, carol, eve, gil, org, other, file, make, folderOf, parentOf };
}

test("folders: editors make, rename and fill them; viewers, guests and outsiders can't", async () => {
  const { db, bob, carol, eve, gil, org, file, make, folderOf } = await setup();
  const f = await make("  Mobile   App ");
  assert.equal((await db.q("select name from folders"))[0].name, "Mobile App");
  assert.equal(await db.tx((q) => renameFolder(q, { folderId: f, userId: bob, name: "Redesign" })), "Redesign");
  await db.tx((q) => moveProject(q, { projectId: file, folderId: f, userId: bob }));
  assert.equal(await folderOf(file), f);

  for (const [who, status] of [[carol, 403], [eve, 404]]) {
    await assert.rejects(db.tx((q) => createFolder(q, { orgId: org, userId: who, name: "x" })), { status });
    await assert.rejects(db.tx((q) => renameFolder(q, { folderId: f, userId: who, name: "x" })), { status });
    await assert.rejects(db.tx((q) => moveFolder(q, { folderId: f, userId: who })), { status });
    await assert.rejects(db.tx((q) => deleteFolder(q, { folderId: f, userId: who })), { status });
    await assert.rejects(db.tx((q) => moveProject(q, { projectId: file, folderId: null, userId: who })), { status });
  }
  await assert.rejects(db.tx((q) => moveProject(q, { projectId: file, folderId: null, userId: gil })), { status: 403 });
  await assert.rejects(make("   "), { status: 400 });
  // A copy lands beside the original.
  assert.equal(await folderOf(await db.tx((q) => duplicateProject(q, { projectId: file, userId: bob }))), f);
});

test("folders: nothing crosses teams, not even straight through the database", async () => {
  const { db, bob, eve, other, file } = await setup();
  const theirs = await db.tx((q) => createFolder(q, { orgId: other, userId: eve, name: "Theirs" }));
  await assert.rejects(db.tx((q) => moveProject(q, { projectId: file, folderId: theirs, userId: bob })), { status: 404 });
  await assert.rejects(db.as(bob, (q) => q("update projects set folder_id = $2 where id = $1", [file, theirs])), /projects_folder/);
  assert.deepEqual(await db.as(bob, (q) => q("select id from folders")), []);
});

test("folders: move into each other, never into themselves", async () => {
  const { db, bob, make, parentOf } = await setup();
  const a = await make("A");
  const b = await make("B", a);
  const c = await make("C", b);
  await assert.rejects(db.tx((q) => moveFolder(q, { folderId: a, parentId: c, userId: bob })), { status: 409 });
  await assert.rejects(db.tx((q) => moveFolder(q, { folderId: a, parentId: a, userId: bob })), { status: 409 });
  await db.tx((q) => moveFolder(q, { folderId: c, parentId: null, userId: bob }));
  assert.equal(await parentOf(c), null);
  await db.tx((q) => moveFolder(q, { folderId: a, parentId: c, userId: bob }));
  assert.equal(await parentOf(a), c);
});

test("deleting a folder keeps what's in it, one level up (files in the trash too)", async () => {
  const { db, bob, org, file, make, folderOf, parentOf } = await setup();
  const a = await make("A");
  const b = await make("B", a);
  const c = await make("C", b);
  const [{ id: binned }] = await db.q("insert into projects (org_id, name) values ($1, 'Old') returning id", [org]);
  for (const id of [file, binned]) await db.tx((q) => moveProject(q, { projectId: id, folderId: b, userId: bob }));
  await db.tx((q) => trashProject(q, { projectId: binned, userId: bob }));
  await db.tx((q) => deleteFolder(q, { folderId: b, userId: bob }));
  assert.deepEqual([await folderOf(file), await folderOf(binned), await parentOf(c)], [a, a, a]);
  await db.tx((q) => deleteFolder(q, { folderId: a, userId: bob }));
  assert.deepEqual([await folderOf(file), await parentOf(c)], [null, null]);
  // A whole team can still be deleted, folders and all.
  await db.tx((q) => moveProject(q, { projectId: file, folderId: c, userId: bob }));
  await db.q("delete from orgs where id = $1", [org]);
  assert.equal((await db.q("select count(*)::int as n from folders"))[0].n, 0);
});

test("pins are your own, for any file you can open", async () => {
  const { db, bob, carol, eve, gil, file, make } = await setup();
  const f = await make("A");
  await db.tx((q) => moveProject(q, { projectId: file, folderId: f, userId: bob }));
  const pin = (userId, on) => db.tx((q) => pinProject(q, { projectId: file, userId, on }));
  await pin(carol, true);
  await pin(carol, true);
  await pin(gil, true);
  await assert.rejects(pin(eve, true), { status: 404 });
  const see = (u) => organization(db.q, u);
  assert.deepEqual((await see(carol)).pins, [file]);
  assert.deepEqual((await see(bob)).pins, []);
  assert.deepEqual((await see(carol)).folderOf, { [file]: f });
  const guest = await see(gil); // the team's folders aren't theirs to see
  assert.deepEqual([guest.pins, guest.folders, guest.folderOf], [[file], [], {}]);
  await pin(carol, false);
  assert.deepEqual((await see(carol)).pins, []);
});

test("a file shared with you can be removed from view, without losing it", async () => {
  const { db, alice, bob, eve, gil, file } = await setup();
  const hide = (userId, on = true) => db.tx((q) => hideProject(q, { projectId: file, userId, on }));
  const role = async () => (await db.q("select project_role_of($1, $2) as role", [file, gil]))[0].role;
  await hide(gil);
  await hide(gil);
  assert.deepEqual([await hiddenProjects(db.q, gil), await hiddenProjects(db.q, alice), await role()], [[file], [], "editor"]);
  // Not a team's own files, nor ones you can't open.
  await assert.rejects(hide(bob), { status: 404 });
  await assert.rejects(hide(eve), { status: 404 });
  // Nobody else can tell.
  assert.equal((await db.as(alice, (q) => q("select * from hidden_files"))).length, 0);
  await hide(gil, false);
  assert.deepEqual(await hiddenProjects(db.q, gil), []);
  // Taken off the file and shared with again: it shows.
  await hide(gil);
  await db.q("delete from project_members where user_id = $1", [gil]);
  await db.q("insert into project_members (project_id, user_id, role) values ($1, $2, 'editor')", [file, gil]);
  assert.deepEqual(await hiddenProjects(db.q, gil), []);
});
