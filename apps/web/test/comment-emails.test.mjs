// Comment emails from end to end: the app's own code and SQL on a throwaway database,
// with stand-ins for Vercel's queue and for Resend (nothing is sent).
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { freshDb, addUser } from "./pg.mjs";
import { applyBatch } from "../../../packages/server/src/cloud-project.js";

const at = (p) => pathToFileURL(path.resolve(import.meta.dirname, "..", p)).href;
const stub = (code) => ({ url: `data:text/javascript,${encodeURIComponent(code)}`, shortCircuit: true });
registerHooks({
  resolve(s, ctx, next) {
    if (s === "@/lib/db") return stub("export const db = { tx: (f) => globalThis.testDb.tx(f), q: (...a) => globalThis.testDb.q(...a) }");
    if (s === "@/lib/env") return stub("export const env = { supabaseServiceKey: 'test' }");
    if (s === "@vercel/queue") return stub("export const send = (...a) => globalThis.testQueue(...a)");
    if (s.startsWith("@/")) return next(at(`${s.slice(2)}.ts`), ctx);
    if (s === "@relay/core") return next(at("../../packages/core/src/index.js"), ctx);
    if (s.startsWith("@relay/server/")) return next(at(`../../packages/server/src/${s.slice(14)}`), ctx);
    return next(s, ctx);
  },
});
process.env.RESEND_API_KEY = "test";
process.env.INVITE_FROM = "relay@example.com";
const { emailNewComments, sendBatch } = await import(at("lib/comment-emails.ts"));

// Alice's file, with Bob and Carol on it; Eve isn't.
async function setup() {
  const db = (globalThis.testDb = await freshDb());
  const ids = {};
  for (const n of ["alice", "bob", "carol", "eve"]) ids[n] = await addUser(db, `${n}@example.com`);
  const org = await db.as(ids.alice, (q) => q("select * from create_org('Design', 'design')").then((r) => r[0]));
  for (const n of ["bob", "carol"]) await db.q("insert into memberships (org_id, user_id, role) values ($1, $2, 'editor')", [org.id, ids[n]]);
  const [{ id: file }] = await db.as(ids.alice, (q) => q("insert into projects (org_id, name, created_by) values ($1, 'Checkout', $2) returning id", [org.id, ids.alice]));
  const w = { db, file, ids, mail: [], queue: [], resend: true, queueUp: true, n: 0 };
  globalThis.fetch = async (_url, o) => {
    if (w.resend) w.mail.push(JSON.parse(o.body));
    return { ok: w.resend, status: w.resend ? 200 : 500, text: async () => "" };
  };
  globalThis.testQueue = async (topic, msg, opts) => {
    if (!w.queueUp) throw new Error("queue down");
    w.queue.push({ msg, opts });
  };
  w.run = async (user, ops) => {
    await new Promise((r) => setTimeout(r, 2)); // comments are told apart by when they were written
    const r = await applyBatch(db, { projectId: file, userId: ids[user], role: "editor", ops: ops.map((o) => ({ opId: `o${w.n++}`, clientId: "t", ...o })) });
    assert.deepEqual(r.rejected, []);
    await emailNewComments(file, r.accepted, "https://relay.test");
  };
  w.thread = (user, id, text = id, tags) => w.run(user, [
    { kind: "create", entity: "threads", id, fields: { pageId: "p", at: { x: 1, y: 1 } } },
    { kind: "create", entity: "comments", id: `${id}-1`, fields: { threadId: id, text, ...w.tags(tags) } },
  ]);
  w.reply = (user, threadId, id, text = id, tags) => w.run(user, [{ kind: "create", entity: "comments", id, fields: { threadId, text, ...w.tags(tags) } }]);
  w.tags = (names) => (names ? { mentions: names.map((n) => ({ id: ids[n], name: n })) } : {});
  w.pass = (minutes) => db.q("update comment_notices set created_at = created_at - make_interval(mins => $1), sent_at = sent_at - make_interval(mins => $1)", [minutes]);
  w.sent = () => w.mail.splice(0).map((m) => `${m.to[0].split("@")[0]}: ${m.subject}`);
  await w.run("alice", [{ kind: "create", entity: "pages", id: "p", fields: { name: "Page", sortKey: "V" } }]);
  return w;
}

test("ten comments in ten minutes: one email, when the wait is up", async () => {
  const w = await setup();
  for (let i = 0; i < 10; i++) await w.thread(i % 2 ? "bob" : "carol", `t${i}`, `Comment ${i} <b>`);
  assert.deepEqual(w.sent(), [], "nothing straight away");
  assert.equal(w.queue.length, 1, "one batch on its way");
  assert.equal(w.queue[0].opts.delaySeconds, 600);
  await w.pass(10);
  await sendBatch(w.queue[0].msg);
  const [m] = w.mail;
  assert.equal(m.subject, "carol and bob left 10 comments on Checkout");
  for (let i = 0; i < 10; i++) assert.ok(m.text.includes(`Comment ${i}`) && m.html.includes(`#comment=t${i}`));
  assert.ok(!m.html.includes("<b>"), "comments are escaped");
  w.mail.length = 0;
  await sendBatch(w.queue[0].msg); // delivered twice
  assert.deepEqual(w.sent(), []);
  await w.thread("bob", "late"); // and the next one starts another
  assert.equal(w.queue.length, 2);
});

test("tags: the first goes now, taking what's waiting; more within ten minutes wait", async () => {
  const w = await setup();
  await w.thread("bob", "t1");
  await w.thread("bob", "t2", "@alice look", ["alice"]);
  assert.deepEqual(w.sent(), ["alice: bob left 2 comments on Checkout and tagged you"]);
  for (let i = 0; i < 9; i++) await w.reply("bob", "t2", `r${i}`, "@alice again", ["alice"]);
  assert.deepEqual(w.sent(), []);
  assert.equal(w.queue.length, 2);
  await w.pass(5);
  await sendBatch(w.queue[0].msg); // the first comment's message: what's waiting isn't due
  assert.deepEqual(w.sent(), []);
  await w.pass(5);
  await sendBatch(w.queue[1].msg);
  assert.deepEqual(w.sent(), ["alice: bob left 9 comments on Checkout and tagged you"]);
  await w.pass(10);
  await w.reply("bob", "t2", "later", "@alice", ["alice"]);
  assert.deepEqual(w.sent(), ["alice: bob tagged you in a comment on Checkout"]);
});

test("emails say how things stand when they go: edits, deletes, access and settings", async () => {
  const w = await setup();
  await w.thread("bob", "t1", "Tpyo");
  await w.thread("bob", "t2", "Never mind");
  await w.run("bob", [{ kind: "patch", entity: "comments", id: "t1-1", fields: { text: "Typo" } }, { kind: "delete", entity: "threads", id: "t2" }]);
  await w.pass(10);
  await sendBatch(w.queue[0].msg);
  assert.ok(w.mail[0].text.includes("Typo") && !w.mail[0].text.includes("Never mind"));
  assert.deepEqual(w.sent(), ["alice: bob commented on Checkout"]);
  // Carol's in the thread, then leaves the team before the batch goes. Alice turns them off.
  await w.reply("carol", "t1", "c");
  await w.reply("bob", "t1", "b");
  await w.db.q("delete from memberships where user_id = $1", [w.ids.carol]);
  await w.db.q("update profiles set comment_emails = false where id = $1", [w.ids.alice]);
  await w.pass(10);
  for (const { msg } of w.queue) await sendBatch(msg);
  assert.deepEqual(w.sent(), ["bob: carol replied on Checkout"]);
});

test("an edit that tags someone tells them, once; people without access never hear", async () => {
  const w = await setup();
  await w.thread("alice", "t1", "Look");
  const edit = (text, tags) => w.run("alice", [{ kind: "patch", entity: "comments", id: "t1-1", fields: { text, mentions: w.tags(tags).mentions ?? null } }]);
  await edit("@bob @eve look", ["bob", "eve"]);
  assert.deepEqual(w.sent(), ["bob: alice tagged you in a comment on Checkout"]);
  await w.pass(20);
  await edit("look");
  await edit("@bob look", ["bob"]);
  assert.deepEqual(w.sent(), []);
  // Through the file's public link: only once Eve has commented here.
  await w.db.q("update projects set link_access = 'view' where id = $1", [w.file]);
  await w.reply("alice", "t1", "r1", "@eve", ["eve"]);
  assert.deepEqual(w.sent(), []);
  await w.reply("eve", "t1", "r2");
  await w.reply("alice", "t1", "r3", "@eve", ["eve"]);
  assert.deepEqual(w.sent(), ["eve: alice tagged you in a comment on Checkout"]);
});

test("resolving a thread tells everyone in it, unless it's reopened first", async () => {
  const w = await setup();
  const resolve = (user, id, on = true) => w.run(user, [{ kind: "patch", entity: "threads", id, fields: { resolved: on || null } }]);
  const flush = async () => {
    await w.pass(10);
    for (const { msg } of w.queue.splice(0)) await sendBatch(msg);
    return w.sent().sort();
  };
  await w.thread("alice", "t1", "Fix the padding");
  await w.reply("bob", "t1", "r1");
  await flush();
  await resolve("carol", "t1");
  await resolve("carol", "t1"); // already is
  assert.equal(w.mail.length, 0, "it waits, like any other");
  await w.pass(10);
  for (const { msg } of w.queue.splice(0)) await sendBatch(msg);
  assert.ok(w.mail.every((m) => m.text.includes("Fix the padding") && m.text.includes("#comment=t1")));
  assert.deepEqual(w.sent().sort(), ["alice: carol resolved your comment on Checkout", "bob: carol resolved a comment on Checkout"]);
  // Reopened before it goes: no email. Resolved again later: another.
  await resolve("alice", "t1", false);
  await resolve("bob", "t1");
  await resolve("bob", "t1", false);
  assert.deepEqual(await flush(), []);
  await resolve("bob", "t1");
  assert.deepEqual(await flush(), ["alice: bob resolved your comment on Checkout"]);
  // With other news on the file, in the same email.
  await w.thread("alice", "t2", "Second");
  await w.thread("bob", "t3", "Third");
  await w.reply("bob", "t2", "r2", "Done");
  await resolve("carol", "t2");
  assert.deepEqual(await flush(), ["alice: bob and carol left 2 comments on Checkout and resolved 1", "bob: carol resolved a comment on Checkout"]);
  // Who resolved it is the server's to say.
  const r = await applyBatch(w.db, { projectId: w.file, userId: w.ids.bob, role: "editor", ops: [{ opId: "x", clientId: "t", kind: "patch", entity: "threads", id: "t3", fields: { resolved: true, resolvedBy: w.ids.alice } }] });
  assert.deepEqual(r.rejected.map((x) => x.error), ["not allowed"]);
});

test("nothing is lost: a failed email is tried again, and a queue that's down sends now", async () => {
  const w = await setup();
  const quiet = console.error;
  console.error = () => {};
  try {
    await w.thread("bob", "t1");
    await w.pass(10);
    w.resend = false;
    await assert.rejects(sendBatch(w.queue[0].msg));
    w.resend = true;
    await sendBatch(w.queue[0].msg);
    assert.deepEqual(w.sent(), ["alice: bob commented on Checkout"]);
    w.resend = false;
    await w.pass(20);
    await w.reply("bob", "t1", "r1", "@alice", ["alice"]); // a tag's email fails: put off
    assert.equal(w.queue.length, 2);
    w.resend = true;
    await w.pass(10);
    await sendBatch(w.queue[1].msg);
    assert.deepEqual(w.sent(), ["alice: bob tagged you in a comment on Checkout"]);
    w.queueUp = false;
    await w.reply("bob", "t1", "r2");
    assert.deepEqual(w.sent(), ["alice: bob replied on Checkout"]);
  } finally {
    console.error = quiet;
  }
});
