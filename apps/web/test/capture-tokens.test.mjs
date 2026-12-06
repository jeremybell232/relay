import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { freshDb, addUser } from "./pg.mjs";
import { checkCaptureToken, cleanOrigin, createCaptureToken, olderThan, revokeCaptureToken, revokeUserCaptureTokens } from "../../../packages/server/src/capture-tokens.js";

async function setup() {
  const db = await freshDb();
  const alice = await addUser(db, "alice@example.com");
  const bob = await addUser(db, "bob@example.com");
  const org = await db.as(alice, (q) => q("select * from create_org('Design', 'design')").then((r) => r[0]));
  const [project] = await db.as(alice, (q) => q("insert into projects (org_id, name) values ($1, 'Checkout') returning id", [org.id]));
  const [other] = await db.as(alice, (q) => q("insert into projects (org_id, name) values ($1, 'Other') returning id", [org.id]));
  return { db, alice, bob, org, project: project.id, other: other.id };
}

const SITE = "https://shop.example.com";

test("capture tokens: work for their project from their origin, and only a hash is kept", async () => {
  const { db, alice, org, project } = await setup();
  const { token, expiresAt } = await createCaptureToken(db.q, { userId: alice, projectId: project, origin: SITE });
  assert.match(token, /^rct_/);
  const hours = (new Date(expiresAt) - Date.now()) / 3600e3;
  assert.ok(hours > 11.9 && hours <= 12, `expires in ${hours}h`);

  const who = await checkCaptureToken(db.q, { token, origin: SITE });
  assert.deepEqual(who, { userId: alice, projectId: project, orgId: org.id, origin: SITE });

  const [row] = await db.q("select token_hash, last_used_at from capture_tokens");
  assert.equal(row.token_hash, createHash("sha256").update(token).digest("hex"));
  assert.ok(row.last_used_at);
});

test("capture tokens: refused from another origin, after expiry, after revoking, or without edit rights", async () => {
  const { db, alice, bob, org, project } = await setup();
  const { token } = await createCaptureToken(db.q, { userId: alice, projectId: project, origin: SITE });
  await assert.rejects(checkCaptureToken(db.q, { token, origin: "https://evil.example" }), { status: 403 });
  await assert.rejects(checkCaptureToken(db.q, { token, origin: null }), { status: 403 });
  await assert.rejects(checkCaptureToken(db.q, { token: "rct_nope", origin: SITE }), { status: 401 });
  await assert.rejects(checkCaptureToken(db.q, { token: `rly_${token.slice(4)}`, origin: SITE }), { status: 401 });

  // Bob is only a commenter: a token made for him doesn't work.
  await db.q("insert into memberships (org_id, user_id, role) values ($1, $2, 'commenter')", [org.id, bob]);
  const bobs = await createCaptureToken(db.q, { userId: bob, projectId: project, origin: SITE });
  await assert.rejects(checkCaptureToken(db.q, { token: bobs.token, origin: SITE }), { status: 401 });

  await db.q("update capture_tokens set expires_at = now() - interval '1 second' where user_id = $1", [alice]);
  await assert.rejects(checkCaptureToken(db.q, { token, origin: SITE }), { status: 401 });

  const fresh = await createCaptureToken(db.q, { userId: alice, projectId: project, origin: SITE });
  await checkCaptureToken(db.q, { token: fresh.token, origin: SITE });
  await revokeCaptureToken(db.q, fresh.token);
  await assert.rejects(checkCaptureToken(db.q, { token: fresh.token, origin: SITE }), { status: 401 });
  // Expired and revoked ones are cleared out when the next one is made.
  await createCaptureToken(db.q, { userId: alice, projectId: project, origin: SITE });
  assert.equal((await db.q("select * from capture_tokens where user_id = $1", [alice])).length, 1);
});

test("capture tokens: only plain http(s) origins, and browsers can't read them", async () => {
  const { db, alice, project } = await setup();
  assert.equal(cleanOrigin("https://a.example"), "https://a.example");
  assert.equal(cleanOrigin("http://localhost:3000"), "http://localhost:3000");
  for (const bad of ["https://a.example/", "https://a.example/path", "javascript:alert(1)", "null", "", "file:///x"]) assert.equal(cleanOrigin(bad), null, bad);
  await assert.rejects(createCaptureToken(db.q, { userId: alice, projectId: project, origin: "null" }), { status: 400 });
  await createCaptureToken(db.q, { userId: alice, projectId: project, origin: SITE });
  assert.equal((await db.as(alice, (q) => q("select * from capture_tokens"))).length, 0);
});

test("capture tokens: relay's extension gets 30 days, from the extension only; other extensions are refused", async () => {
  const { db, alice, project } = await setup();
  const EXT = "chrome-extension://kggbbhoakbhbfjhmbekclligndiemaeo";
  assert.equal(cleanOrigin(EXT), EXT);
  assert.equal(cleanOrigin("chrome-extension://abcdefghijklmnopabcdefghijklmnop"), null); // not relay's
  await assert.rejects(createCaptureToken(db.q, { userId: alice, projectId: project, origin: "chrome-extension://abcdefghijklmnopabcdefghijklmnop" }), { status: 400 });

  const { token, expiresAt } = await createCaptureToken(db.q, { userId: alice, projectId: project, origin: EXT });
  const days = (new Date(expiresAt) - Date.now()) / 86400e3;
  assert.ok(days > 29.9 && days <= 30, `expires in ${days} days`);
  assert.equal((await checkCaptureToken(db.q, { token, origin: EXT })).origin, EXT);
  assert.equal((await checkCaptureToken(db.q, { token, origin: null })).origin, EXT); // background requests without an Origin
  // A website that got hold of it can't use it from its pages.
  await assert.rejects(checkCaptureToken(db.q, { token, origin: SITE }), { status: 403 });
  // And a website's token still needs its website.
  const site = await createCaptureToken(db.q, { userId: alice, projectId: project, origin: SITE });
  await assert.rejects(checkCaptureToken(db.q, { token: site.token, origin: null }), { status: 403 });
});

test("extension versions compare as numbers", () => {
  assert.equal(olderThan("0.1.0", "0.2.0"), true);
  assert.equal(olderThan("0.10.0", "0.9.0"), false);
  assert.equal(olderThan("0.2.0", "0.2.0"), false);
  assert.equal(olderThan("1.0", "0.9.9"), false);
  assert.equal(olderThan("garbage", "0.1.0"), true);
});

test("capture failures: a table only the server can read", async () => {
  const { db, alice, project } = await setup();
  await db.q("insert into capture_failures (user_id, project_id, source, stage, message, host) values ($1, $2, 'extension', 'upload', 'boom', 'example.com')", [alice, project]);
  assert.equal((await db.q("select * from capture_failures")).length, 1);
  assert.equal((await db.as(alice, (q) => q("select * from capture_failures"))).length, 0);
});

test("capture tokens: signing out revokes all of that user's, and nobody else's", async () => {
  const { db, alice, bob, org, project } = await setup();
  await db.q("insert into memberships (org_id, user_id, role) values ($1, $2, 'editor')", [org.id, bob]);
  const EXT = "chrome-extension://kggbbhoakbhbfjhmbekclligndiemaeo";
  const ext = await createCaptureToken(db.q, { userId: alice, projectId: project, origin: EXT });
  const site = await createCaptureToken(db.q, { userId: alice, projectId: project, origin: SITE });
  const bobs = await createCaptureToken(db.q, { userId: bob, projectId: project, origin: SITE });
  await revokeUserCaptureTokens(db.q, alice);
  await assert.rejects(checkCaptureToken(db.q, { token: ext.token, origin: EXT }), { status: 401 });
  await assert.rejects(checkCaptureToken(db.q, { token: site.token, origin: SITE }), { status: 401 });
  assert.equal((await checkCaptureToken(db.q, { token: bobs.token, origin: SITE })).userId, bob);
});
