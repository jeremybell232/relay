import { test } from "node:test";
import assert from "node:assert/strict";
import { freshDb, addUser } from "./pg.mjs";
import { applyBatch } from "../../../packages/server/src/cloud-project.js";
import { markRead } from "../../../packages/server/src/comment-reads.js";
import { listNotifications, notifyComments, readNotifications } from "../../../packages/server/src/notifications.js";
import { acceptInvite, inviteToFile, inviteToTeam } from "../../../packages/server/src/sharing.js";

// Alice's file, with Bob and Carol on it; Eve isn't.
async function setup() {
  const db = await freshDb();
  const ids = {};
  for (const n of ["alice", "bob", "carol", "eve"]) ids[n] = await addUser(db, `${n}@example.com`);
  const org = await db.as(ids.alice, (q) => q("select * from create_org('Design', 'design')").then((r) => r[0]));
  for (const n of ["bob", "carol"]) await db.q("insert into memberships (org_id, user_id, role) values ($1, $2, 'editor')", [org.id, ids[n]]);
  const [{ id: file }] = await db.as(ids.alice, (q) => q("insert into projects (org_id, name, created_by) values ($1, 'Checkout', $2) returning id", [org.id, ids.alice]));
  let n = 0;
  const w = { db, ids, org, file };
  w.run = async (user, ...ops) => {
    const r = await applyBatch(db, { projectId: file, userId: ids[user], role: "editor", ops: ops.map(([kind, entity, id, fields]) => ({ opId: `o${n++}`, clientId: "t", kind, entity, id, ...(fields ? { fields } : {}) })) });
    assert.deepEqual(r.rejected, []);
    await notifyComments(db, { projectId: file, entries: r.accepted });
  };
  w.thread = (user, id) => w.run(user, ["create", "threads", id, { pageId: "p", at: { x: 1, y: 1 } }], ["create", "comments", `${id}-1`, { threadId: id, text: id }]);
  w.list = (user) => listNotifications(db, { userId: ids[user] });
  w.seen = async (user) => (await w.list(user)).map((i) => `${i.name} ${i.kind}${i.unread ? "*" : ""}`);
  await w.run("alice", ["create", "pages", "p", { name: "Page", sortKey: "V" }]);
  return w;
}

test("comments, replies, tags and resolving reach the right people, and only them", async () => {
  const w = await setup();
  await w.thread("bob", "t1");
  assert.deepEqual(await w.seen("alice"), ["bob comment*"]);
  const [i] = await w.list("alice");
  assert.deepEqual([i.file, i.team, i.threadId, i.yours], ["Checkout", "Design", "t1", false]);
  await w.run("alice", ["create", "comments", "r1", { threadId: "t1", text: "@carol @eve", mentions: [{ id: w.ids.carol, name: "carol" }, { id: w.ids.eve, name: "eve" }] }]);
  assert.deepEqual(await w.seen("bob"), ["alice reply*"]);
  assert.deepEqual(await w.seen("carol"), ["alice tag*"]);
  assert.deepEqual(await w.seen("eve"), [], "not on the file");
  await w.run("carol", ["patch", "threads", "t1", { resolved: true }]);
  assert.deepEqual(await w.seen("bob"), ["carol resolved*", "alice reply*"]);
  assert.equal((await w.list("bob"))[0].yours, true);
  // Reopened, deleted, or no longer theirs to see: gone.
  await w.run("carol", ["patch", "threads", "t1", { resolved: null }]);
  assert.deepEqual(await w.seen("bob"), ["alice reply*"]);
  await w.run("alice", ["delete", "comments", "r1"]);
  assert.deepEqual(await w.seen("bob"), []);
  await w.thread("carol", "t2");
  await w.db.q("update projects set deleted_at = now()");
  assert.deepEqual(await w.seen("alice"), []);
});

test("read here, or by opening the thread in the file", async () => {
  const w = await setup();
  await w.thread("bob", "t1");
  await w.thread("bob", "t2");
  await w.thread("bob", "t3");
  const [three, two] = await w.list("alice");
  await readNotifications(w.db, { userId: w.ids.carol, ids: [three.id] });
  assert.equal((await w.list("alice"))[0].unread, true, "someone else can't read yours");
  await readNotifications(w.db, { userId: w.ids.alice, ids: [three.id] });
  await markRead(w.db, { projectId: w.file, userId: w.ids.alice, threads: { t2: two.at } });
  assert.deepEqual((await w.list("alice")).map((i) => i.unread), [false, false, true]);
  await readNotifications(w.db, { userId: w.ids.alice });
  assert.ok((await w.list("alice")).every((i) => !i.unread));
  // Resolving again is news again.
  await w.run("bob", ["create", "comments", "a", { threadId: "t1", text: "x" }]);
  await w.run("alice", ["patch", "threads", "t1", { resolved: true }]);
  await readNotifications(w.db, { userId: w.ids.bob });
  await w.run("alice", ["patch", "threads", "t1", { resolved: null }], ["patch", "threads", "t1", { resolved: true }]);
  assert.deepEqual(await w.seen("bob"), ["alice resolved*"]);
});

test("whoever sent an invite hears when it's accepted", async () => {
  const w = await setup();
  const a = await w.db.tx((q) => inviteToFile(q, { projectId: w.file, userId: w.ids.bob, emails: "eve@example.com", role: "editor" }));
  await w.db.tx((q) => acceptInvite(q, { inviteId: a.results[0].inviteId, userId: w.ids.eve }));
  const b = await w.db.tx((q) => inviteToTeam(q, { orgId: w.org.id, userId: w.ids.bob, emails: "eve@example.com", role: "editor" }));
  await w.db.tx((q) => acceptInvite(q, { inviteId: b.results[0].inviteId, userId: w.ids.eve }));
  assert.deepEqual((await w.list("bob")).map((i) => [i.name, i.kind, i.file, i.team, i.role]), [["eve", "joined", null, "Design", "editor"], ["eve", "joined", "Checkout", "Design", "editor"]]);
  assert.deepEqual(await w.seen("alice"), []);
});
