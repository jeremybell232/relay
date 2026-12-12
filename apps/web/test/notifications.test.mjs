import { test } from "node:test";
import assert from "node:assert/strict";
import { freshDb, addUser } from "./pg.mjs";
import { applyBatch } from "../../../packages/server/src/cloud-project.js";
import { markRead } from "../../../packages/server/src/comment-reads.js";
import { listNotifications, notifyComments, readNotifications } from "../../../packages/server/src/notifications.js";
import { answerRequest, hasAsked, requestAccess, requestsFor, requestsOn } from "../../../packages/server/src/access-requests.js";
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

test("asking for access: the right people hear, any editor answers, and it opens the file", async () => {
  const w = await setup();
  const { db, ids, file } = w;
  const ask = (user, projectId = file) => db.tx((q) => requestAccess(q, { projectId, userId: ids[user] }));
  const answer = (user, requestId, yes) => db.tx((q) => answerRequest(q, { requestId, userId: ids[user], yes }));
  const role = async (user) => (await db.q("select project_role_of($1, $2) as role", [file, ids[user]]))[0].role;
  // Alice made it and owns the team; editors don't hear, but can see it on the file.
  const r = await ask("eve");
  assert.deepEqual([r.file, r.name, r.email, r.to.map((p) => p.email)], ["Checkout", "eve", "eve@example.com", ["alice@example.com"]]);
  assert.equal(await ask("eve"), null, "once is enough");
  assert.equal(await db.tx((q) => hasAsked(q, { projectId: file, userId: ids.eve })), true);
  assert.deepEqual([(await requestsFor(db.q, ids.alice)).length, (await requestsFor(db.q, ids.bob)).length, (await requestsFor(db.q, ids.eve)).length], [1, 0, 0]);
  const [open] = await requestsOn(db.q, file);
  // Not there, or yours already: nothing to say.
  assert.equal(await ask("eve", "00000000-0000-4000-8000-000000000000"), null);
  assert.equal(await ask("eve", "nope"), null);
  assert.equal(await ask("bob"), null);
  // Only people who can edit the file answer.
  await assert.rejects(answer("eve", open.id, true), { status: 404 });
  assert.equal(await role("eve"), null);
  // Declined: no access, and no asking again for a day.
  await answer("bob", open.id, false);
  assert.deepEqual([await role("eve"), (await requestsFor(db.q, ids.alice)).length, await ask("eve"), (await w.list("eve")).length], [null, 0, null, 0]);
  await db.q("update access_requests set answered_at = now() - interval '2 days', created_at = now() - interval '2 days'");
  assert.ok(await ask("eve"));
  const [again] = await requestsFor(db.q, ids.alice);
  assert.equal((await answer("alice", again.id, true)).email, "eve@example.com");
  await assert.rejects(answer("bob", again.id, false), { status: 409 });
  assert.deepEqual([await role("eve"), await w.seen("eve"), (await requestsOn(db.q, file)).length], ["editor", ["alice granted*"], 0]);
  // Someone let in another way isn't waiting any more; nor is a file in the trash.
  await db.q("delete from project_members");
  assert.ok(await ask("eve"), "removed since: can ask again");
  await db.q("update projects set deleted_at = now()");
  assert.equal((await requestsFor(db.q, ids.alice)).length, 0);
  assert.equal(await ask("eve"), null);
});
