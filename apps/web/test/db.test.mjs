import { test } from "node:test";
import assert from "node:assert/strict";
import { freshDb, addUser } from "./pg.mjs";
import { applyBatch, opsSince } from "../../../packages/server/src/cloud-project.js";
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
