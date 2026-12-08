import { test } from "node:test";
import assert from "node:assert/strict";
import { freshDb, addUser } from "./pg.mjs";
import { deleteProjectForever, duplicateProject, renameProject, trashProject } from "../../../packages/server/src/project-files.js";

async function setup() {
  const db = await freshDb();
  const alice = await addUser(db, "alice@example.com"); // owner
  const bob = await addUser(db, "bob@example.com"); // editor
  const carol = await addUser(db, "carol@example.com"); // commenter
  const eve = await addUser(db, "eve@example.com"); // not in the team
  const org = await db.as(alice, (q) => q("select * from create_org('Design', 'design')").then((r) => r[0]));
  await db.q("insert into memberships (org_id, user_id, role) values ($1, $2, 'editor'), ($1, $3, 'commenter')", [org.id, bob, carol]);
  const state = { version: 3, project: {}, pages: { p1: { id: "p1", name: "Page 1", sortKey: "V" } }, placements: { s1: { id: "s1", pageId: "p1", x: 0, y: 0 } }, snapshots: {}, annotations: {} };
  const [project] = await db.q("insert into projects (org_id, name, state, seq) values ($1, 'Checkout', $2, 7) returning id", [org.id, state]);
  await db.q("insert into snapshots (project_id, id, meta, html_sha, picture_sha) values ($1, 's1', '{\"title\":\"Home\"}', 'h1', 'p1'), ($1, 's2', '{}', 'h2', null)", [project.id]);
  await db.q("update snapshots set deleted_at = now() where id = 's2'");
  return { db, alice, bob, carol, eve, org, project: project.id };
}

test("duplicate: a copy in the same team with the layout and every snapshot", async () => {
  const { db, bob, org, project } = await setup();
  const id = await db.tx((q) => duplicateProject(q, { projectId: project, userId: bob }));
  const [copy] = await db.q("select org_id, name, state, seq, created_by from projects where id = $1", [id]);
  assert.equal(copy.org_id, org.id);
  assert.equal(copy.name, "Checkout (copy)");
  assert.equal(Number(copy.seq), 0);
  assert.equal(copy.created_by, bob);
  assert.deepEqual(copy.state.placements, { s1: { id: "s1", pageId: "p1", x: 0, y: 0 } });
  const snaps = await db.q("select id, meta, html_sha, picture_sha, deleted_at is not null as trashed from snapshots where project_id = $1 order by id", [id]);
  assert.deepEqual(snaps.map((s) => [s.id, s.html_sha, s.picture_sha, s.trashed]), [["s1", "h1", "p1", false], ["s2", "h2", null, true]]);
  assert.equal(snaps[0].meta.title, "Home");
  // The original is untouched.
  assert.equal((await db.q("select count(*)::int as n from snapshots where project_id = $1", [project]))[0].n, 2);
});

test("duplicate: editors only, and not from the trash or another team", async () => {
  const { db, carol, eve, bob, project } = await setup();
  await assert.rejects(db.tx((q) => duplicateProject(q, { projectId: project, userId: carol })), { status: 403 });
  await assert.rejects(db.tx((q) => duplicateProject(q, { projectId: project, userId: eve })), { status: 404 });
  await db.tx((q) => trashProject(q, { projectId: project, userId: bob }));
  await assert.rejects(db.tx((q) => duplicateProject(q, { projectId: project, userId: bob })), { status: 404 });
});

test("trash: editors move a file to the trash and back; commenters and outsiders can't", async () => {
  const { db, bob, carol, eve, project } = await setup();
  await assert.rejects(db.tx((q) => trashProject(q, { projectId: project, userId: carol })), { status: 403 });
  await assert.rejects(db.tx((q) => trashProject(q, { projectId: project, userId: eve })), { status: 404 });
  await db.tx((q) => trashProject(q, { projectId: project, userId: bob }));
  assert.ok((await db.q("select deleted_at from projects where id = $1", [project]))[0].deleted_at);
  await db.tx((q) => trashProject(q, { projectId: project, userId: bob, restore: true }));
  assert.equal((await db.q("select deleted_at from projects where id = $1", [project]))[0].deleted_at, null);
});

test("delete for good: owners only, only from the trash, and its snapshots go too", async () => {
  const { db, alice, bob, project } = await setup();
  await assert.rejects(db.tx((q) => deleteProjectForever(q, { projectId: project, userId: alice })), { status: 409 });
  await db.tx((q) => trashProject(q, { projectId: project, userId: bob }));
  await assert.rejects(db.tx((q) => deleteProjectForever(q, { projectId: project, userId: bob })), { status: 403 });
  await db.tx((q) => deleteProjectForever(q, { projectId: project, userId: alice }));
  assert.equal((await db.q("select count(*)::int as n from projects")).at(0).n, 0);
  assert.equal((await db.q("select count(*)::int as n from snapshots")).at(0).n, 0);
});

test("rename: editors only, tidied, never empty", async () => {
  const { db, bob, carol, eve, project } = await setup();
  assert.equal(await db.tx((q) => renameProject(q, { projectId: project, userId: bob, name: "  Checkout   v2 " })), "Checkout v2");
  assert.equal((await db.q("select name from projects where id = $1", [project]))[0].name, "Checkout v2");
  await assert.rejects(db.tx((q) => renameProject(q, { projectId: project, userId: bob, name: "   " })), { status: 400 });
  await assert.rejects(db.tx((q) => renameProject(q, { projectId: project, userId: carol, name: "X" })), { status: 403 });
  await assert.rejects(db.tx((q) => renameProject(q, { projectId: project, userId: eve, name: "X" })), { status: 404 });
});

test("the trash empties itself after 30 days", async () => {
  const db = await freshDb();
  const u = await addUser(db, "purge@example.com");
  const org = (await db.as(u, (q) => q("select * from create_org('Trash team', 'trash-team')"))).at(0).id;
  const mk = async (name, trashed) =>
    (await db.q("insert into projects (org_id, name, deleted_at) values ($1, $2, $3) returning id", [org, name, trashed])).at(0).id;
  const old = await mk("old", new Date(Date.now() - 31 * 86400e3));
  const recent = await mk("recent", new Date(Date.now() - 29 * 86400e3));
  const live = await mk("live", null);
  const [{ purge_trash: n }] = await db.q("select public.purge_trash()");
  assert.equal(n, 1);
  const left = (await db.q("select id from projects")).map((r) => r.id).sort();
  assert.deepEqual(left, [recent, live].sort());
  assert.ok(!left.includes(old));
});
