import { test } from "node:test";
import assert from "node:assert/strict";
import { freshDb, addUser } from "./pg.mjs";
import { applyBatch, opsSince, commentNotices } from "../../../packages/server/src/cloud-project.js";
import { markRead, readsOf } from "../../../packages/server/src/comment-reads.js";
import { Replica, emptyState } from "../../../packages/core/src/index.js";

async function setup() {
  const db = await freshDb();
  const alice = await addUser(db, "alice@example.com");
  const bob = await addUser(db, "bob@example.com");
  const eve = await addUser(db, "eve@example.com");
  const org = await db.as(alice, (q) => q("select * from create_org('Design', 'design')").then((r) => r[0]));
  await db.q("insert into memberships (org_id, user_id, role) values ($1, $2, 'commenter')", [org.id, bob]);
  const [project] = await db.as(alice, (q) => q("insert into projects (org_id, name) values ($1, 'Checkout') returning id", [org.id]));
  return { db, alice, bob, eve, org, project: project.id };
}
let n = 0;
const op = (kind, entity, id, fields) => ({ opId: `t:${n++}`, clientId: "t", kind, entity, id, ...(fields ? { fields } : {}) });

test("new accounts get a profile; creating a team makes you its owner", async () => {
  const { db, alice, org } = await setup();
  assert.equal((await db.q("select email from profiles where id = $1", [alice]))[0].email, "alice@example.com");
  assert.equal((await db.q("select role from memberships where org_id = $1 and user_id = $2", [org.id, alice]))[0].role, "owner");
});

test("row-level security: members see their projects, others see nothing", async () => {
  const { db, alice, bob, eve } = await setup();
  assert.equal((await db.as(alice, (q) => q("select id from projects"))).length, 1);
  assert.equal((await db.as(bob, (q) => q("select id from projects"))).length, 1);
  assert.equal((await db.as(eve, (q) => q("select id from projects"))).length, 0);
  assert.equal((await db.as(eve, (q) => q("select id from orgs"))).length, 0);
  // Browsers can't write project state directly, even members.
  await assert.rejects(db.as(alice, (q) => q("insert into ops (project_id, seq, op_id, op) select id, 1, 'x', '{}' from projects")));
  // Commenters can't create projects.
  await assert.rejects(db.as(bob, (q) => q("insert into projects (org_id, name) select org_id, 'Nope' from memberships where user_id = auth.uid()")));
});

test("realtime: only members may listen to a project's channel", async () => {
  const { db, alice, eve, project } = await setup();
  const canListen = (user) =>
    db.as(user, async (q, t) => {
      await t.query(`select set_config('realtime.topic', $1, true)`, [`project:${project}`]);
      return (await q("select realtime.topic() like 'project:%' and public.role_in_project(nullif(split_part(realtime.topic(), ':', 2), '')::uuid) is not null as ok"))[0].ok;
    });
  assert.equal(await canListen(alice), true);
  assert.equal(await canListen(eve), false);
});

test("presence: anyone signed in who can open a file is seen in it, and can send nothing else there", async () => {
  const { db, alice, bob, eve, project } = await setup();
  const send = (user, topic, extension = "presence") =>
    db.as(user, async (q, t) => {
      await t.query(`select set_config('realtime.topic', $1, true)`, [topic]);
      await q("insert into realtime.messages (topic, extension) values ($1, $2)", [topic, extension]);
      return (await q("select 1 from realtime.messages where topic = $1", [topic])).length > 0;
    }).catch(() => false);
  const here = `here:${project}`;
  assert.deepEqual([await send(alice, here), await send(bob, here), await send(eve, here)], [true, true, false]);
  await db.q("update projects set link_access = 'view' where id = $1", [project]);
  assert.equal(await send(eve, here), true, "through its link");
  // Not messages, and nothing on the channel live edits come on.
  assert.deepEqual([await send(alice, here, "broadcast"), await send(alice, `project:${project}`), await send(alice, "here:nope")], [false, false, false]);
  await db.q("update projects set deleted_at = now() where id = $1", [project]);
  assert.equal(await send(alice, here), false, "in the trash");
});

test("ops: numbered in order, logged, resends ignored, roles enforced", async () => {
  const { db, alice, bob, project } = await setup();
  const a = op("create", "pages", "p1", { name: "One", sortKey: "V" });
  const r1 = await applyBatch(db, { projectId: project, userId: alice, role: "editor", ops: [a, op("create", "placements", "s1", { pageId: "p1", x: 1, y: 2 })] });
  assert.deepEqual(r1.accepted.map((e) => e.seq), [1, 2]);
  const r2 = await applyBatch(db, { projectId: project, userId: alice, role: "editor", ops: [a] });
  assert.equal(r2.accepted.length, 0);
  const r3 = await applyBatch(db, { projectId: project, userId: bob, role: "commenter", ops: [op("patch", "pages", "p1", { name: "Hijack" }), op("create", "annotations", "a1", { pageId: "p1", type: "note", text: "Nice" })] });
  assert.deepEqual(r3.rejected.map((r) => r.error), ["not allowed"]);
  assert.equal(r3.accepted.length, 1);
  const [{ state, seq }] = await db.q("select state, seq from projects where id = $1", [project]);
  assert.equal(Number(seq), 3);
  assert.equal(state.pages.p1.name, "One");
  assert.equal(state.annotations.a1.text, "Nice");
  assert.deepEqual((await opsSince(db, project, 1)).map((e) => e.seq), [2, 3]);
  assert.deepEqual(await opsSince(db, project, 3), []);
});

test("concurrent clients converge on the server's order", async () => {
  const { db, alice, project } = await setup();
  const clients = ["a", "b", "c"].map((id) => ({ id, rep: new Replica(emptyState(), 0) }));
  const batches = [];
  for (let i = 0; i < 30; i++) {
    const c = clients[i % 3];
    const o = { ...op(i % 4 ? "patch" : "create", "pages", `p${i % 3}`, { name: `${c.id}${i}`, sortKey: "V" }), clientId: c.id };
    if (o.kind === "create") o.kind = "create";
    c.rep.local([o]);
    batches.push(applyBatch(db, { projectId: project, userId: alice, role: "editor", clientId: c.id, ops: [o] }));
  }
  await Promise.all(batches);
  const all = await opsSince(db, project, 0);
  for (const c of clients) c.rep.remote(all);
  const [{ state }] = await db.q("select state from projects where id = $1", [project]);
  for (const c of clients) {
    assert.equal(c.rep.pending.length, 0);
    assert.deepEqual(JSON.parse(JSON.stringify(c.rep.state)), state);
  }
});

test("comments: the server stamps who and when; only authors edit, authors or editors delete", async () => {
  const { db, project, alice, bob } = await setup();
  const page = op("create", "pages", "p1", { name: "Page 1", sortKey: "a0" });
  await applyBatch(db, { projectId: project, userId: alice, role: "editor", ops: [page] });
  const fake = "00000000-0000-0000-0000-000000000000";
  // Bob (a commenter) starts a thread, claiming to be someone else at another time.
  const r1 = await applyBatch(db, { projectId: project, userId: bob, role: "commenter", ops: [
    op("create", "threads", "t1", { pageId: "p1", at: { x: 1, y: 2 }, author: fake, createdAt: "2000-01-01T00:00:00Z" }),
    op("create", "comments", "c1", { threadId: "t1", text: "Is this right?", author: fake }),
  ] });
  assert.equal(r1.accepted.length, 2);
  for (const { op: o } of r1.accepted) {
    assert.equal(o.fields.author, bob);
    assert.notEqual(o.fields.createdAt, "2000-01-01T00:00:00Z");
  }
  // Alice replies and resolves; she can't edit Bob's words, or reassign the thread.
  const r2 = await applyBatch(db, { projectId: project, userId: alice, role: "editor", ops: [
    op("create", "comments", "c2", { threadId: "t1", text: "Yes" }),
    op("patch", "comments", "c1", { text: "Rewritten" }),
    op("patch", "threads", "t1", { author: alice }),
    op("patch", "threads", "t1", { resolved: true }),
    op("create", "comments", "c3", { threadId: "nope", text: "Orphan" }),
    op("create", "comments", "c4", { threadId: "t1", text: "   " }),
  ] });
  assert.deepEqual(r2.accepted.map((e) => e.op.id), ["c2", "t1"]);
  assert.deepEqual(r2.rejected.map((e) => e.error), ["not allowed", "not allowed", "no such thread", "bad comment text"]);
  // Bob edits his own comment (stamped as edited), can't delete Alice's; Alice (an editor) can delete his.
  const r3 = await applyBatch(db, { projectId: project, userId: bob, role: "commenter", ops: [op("patch", "comments", "c1", { text: "Is this right? (edited)" }), op("delete", "comments", "c2")] });
  assert.equal(r3.accepted.length, 1);
  assert.ok(r3.accepted[0].op.fields.editedAt);
  assert.deepEqual(r3.rejected.map((e) => e.error), ["not allowed"]);
  const r4 = await applyBatch(db, { projectId: project, userId: alice, role: "editor", ops: [op("delete", "threads", "t1")] });
  assert.equal(r4.accepted.length, 1);
  const [row] = await db.q("select state from projects where id = $1", [project]);
  const state = typeof row.state === "string" ? JSON.parse(row.state) : row.state;
  assert.equal(state.comments.c1.text, "Is this right? (edited)");
  assert.equal(state.threads.t1.deleted, true);
});

test("comment emails: a new thread tells the file's creator, a reply everyone in the thread, never the writer", () => {
  const state = {
    threads: { t1: { id: "t1", pageId: "p1", author: "bob", createdAt: "2026-01-01T00:00:00Z" } },
    comments: {
      c1: { id: "c1", threadId: "t1", text: "First", author: "bob", createdAt: "2026-01-01T00:00:00Z" },
      c2: { id: "c2", threadId: "t1", text: "Reply", author: "carol", createdAt: "2026-01-01T00:01:00Z" },
      c3: { id: "c3", threadId: "t1", text: "Again", author: "bob", createdAt: "2026-01-01T00:02:00Z" },
    },
  };
  const entry = (id) => ({ seq: 1, op: { kind: "create", entity: "comments", id } });
  assert.deepEqual(commentNotices(state, [entry("c1")], { creator: "alice" }).map((n) => [n.isReply, n.to]), [[false, ["alice"]]]);
  assert.deepEqual(commentNotices(state, [entry("c1")], { creator: "bob" }), []); // your own file
  assert.deepEqual(commentNotices(state, [entry("c2")], { creator: "alice" }).map((n) => [n.isReply, n.to]), [[true, ["bob"]]]);
  assert.deepEqual(commentNotices(state, [entry("c3")], { creator: "alice" }).map((n) => n.to), [["carol"]]);
  assert.deepEqual(commentNotices(state, [{ seq: 2, op: { kind: "patch", entity: "comments", id: "c3" } }]), []);
});

test("comment emails: the migration adds the setting and the sent log", async () => {
  const { db, alice } = await setup();
  const [p] = await db.q("select comment_emails from profiles where id = $1", [alice]);
  assert.equal(p.comment_emails, true);
  await db.q("select user_id, project_id, thread_id, sent_at from comment_emails_sent limit 0");
});

test("tagging: kept with the comment; only its author changes it; those tagged are told, once", async () => {
  const { db, alice, bob, eve, project } = await setup();
  const run = async (userId, role, ops) => {
    const r = await applyBatch(db, { projectId: project, userId, role, ops });
    const [row] = await db.q("select state from projects where id = $1", [project]);
    const state = typeof row.state === "string" ? JSON.parse(row.state) : row.state;
    return { r, state, notices: commentNotices(state, r.accepted, { creator: alice }) };
  };
  await run(alice, "editor", [op("create", "pages", "p1", { name: "Page 1", sortKey: "V" })]);
  // Alice tags Bob (and herself): Bob hears he was tagged.
  const a = await run(alice, "editor", [
    op("create", "threads", "t1", { pageId: "p1", at: { x: 1, y: 2 } }),
    op("create", "comments", "c1", { threadId: "t1", text: "@Bob and @Alice look", mentions: [{ id: bob, name: "Bob", extra: 1 }, { id: alice, name: "Alice" }] }),
  ]);
  assert.deepEqual(a.state.comments.c1.mentions, [{ id: bob, name: "Bob" }, { id: alice, name: "Alice" }]);
  assert.deepEqual(a.notices.map((n) => [n.to, n.tagged]), [[[], [bob]]]);
  // Bob tags the file's creator, who started the thread: told once, as tagged.
  const b = await run(bob, "commenter", [op("create", "comments", "c2", { threadId: "t1", text: "@Alice ok", mentions: [{ id: alice, name: "Alice" }] })]);
  assert.deepEqual(b.notices.map((n) => [n.to, n.tagged]), [[[], [alice]]]);
  // An edit tells only those it adds; the same edit without new tags tells nobody.
  const c = await run(alice, "editor", [op("patch", "comments", "c1", { text: "@Bob and @Eve", mentions: [{ id: bob, name: "Bob" }, { id: eve, name: "Eve" }] })]);
  assert.deepEqual(c.notices.map((n) => [n.isEdit, n.to, n.tagged]), [[true, [], [eve]]]);
  const d = await run(alice, "editor", [op("patch", "comments", "c1", { text: "@Bob and @Eve!" })]);
  assert.deepEqual(d.notices, []);
  assert.equal(d.state.comments.c1.mentions.length, 2);
  // Someone tagged hears about later replies; removing the tags clears them.
  const e = await run(alice, "editor", [op("create", "comments", "c3", { threadId: "t1", text: "Done" })]);
  assert.deepEqual(new Set(e.notices[0].to), new Set([bob, eve]));
  const f = await run(alice, "editor", [op("patch", "comments", "c1", { text: "Never mind", mentions: null })]);
  assert.equal(f.state.comments.c1.mentions, undefined);
  // Not someone else's comment, and nothing malformed.
  const g = await run(bob, "commenter", [
    op("patch", "comments", "c1", { text: "x", mentions: [{ id: eve, name: "Eve" }] }),
    op("patch", "comments", "c2", { mentions: [{ id: eve, name: "Eve" }] }),
    op("create", "comments", "c4", { threadId: "t1", text: "x", mentions: "eve" }),
  ]);
  assert.deepEqual(g.r.rejected.map((x) => x.error), ["not allowed", "not allowed", "bad mentions"]);
});

test("read comments: kept per person, merged, and only ids and times", async () => {
  const { db, alice, bob, project } = await setup();
  const of = (userId) => readsOf(db, { projectId: project, userId });
  assert.deepEqual(await of(alice), { since: null, threads: {} });
  await markRead(db, { projectId: project, userId: alice, threads: { t1: "2026-01-01T00:00:00.000Z", "bad id": "2026-01-01T00:00:00Z", t2: "nope", t3: 5 } });
  await markRead(db, { projectId: project, userId: alice, threads: { t4: "" } });
  assert.deepEqual((await of(alice)).threads, { t1: "2026-01-01T00:00:00.000Z", t4: "" });
  await markRead(db, { projectId: project, userId: alice, threads: { t1: "2026-02-01T00:00:00.000Z" } });
  assert.equal((await of(alice)).threads.t1, "2026-02-01T00:00:00.000Z");
  await markRead(db, { projectId: project, userId: alice, threads: null });
  assert.deepEqual((await of(bob)).threads, {});
  // Not from a browser, even your own.
  assert.equal((await db.as(alice, (q) => q("select * from comment_reads"))).length, 0);
});
