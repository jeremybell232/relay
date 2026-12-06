import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { freshDb, addUser } from "./pg.mjs";
import { createLoginCode, exchangeLoginCode, sha256hex, sha256url } from "../../../packages/server/src/cli-auth.js";

const pkce = () => {
  const verifier = randomBytes(48).toString("base64url");
  return { verifier, challenge: sha256url(verifier) };
};

test("relay login: a code works once, only with its verifier, and only a hash is kept", async () => {
  const db = await freshDb();
  const alice = await addUser(db, "alice@example.com");
  const { verifier, challenge } = pkce();

  const wrong = await createLoginCode(db.q, { userId: alice, challenge, name: "relay CLI on Alice’s Mac<script>" });
  await assert.rejects(exchangeLoginCode(db.q, { code: wrong, verifier: pkce().verifier }), /expired/);
  // A failed attempt uses the code up too.
  await assert.rejects(exchangeLoginCode(db.q, { code: wrong, verifier }), /expired/);

  const code = await createLoginCode(db.q, { userId: alice, challenge, name: "relay CLI on Alice’s Mac<script>" });
  const out = await exchangeLoginCode(db.q, { code, verifier });
  assert.equal(out.email, "alice@example.com");
  assert.match(out.token, /^rly_/);
  const [row] = await db.q("select user_id, name, token_hash from api_tokens where id = $1", [out.tokenId]);
  assert.equal(row.user_id, alice);
  assert.equal(row.name, "relay CLI on Alice’s Macscript");
  assert.equal(row.token_hash, sha256hex(out.token));
  assert.equal((await db.q("select * from api_tokens where token_hash = $1", [out.token])).length, 0);
  await assert.rejects(exchangeLoginCode(db.q, { code, verifier }), /expired/);
});

test("relay login: expired codes and malformed input are refused", async () => {
  const db = await freshDb();
  const alice = await addUser(db, "alice@example.com");
  const { verifier, challenge } = pkce();
  const code = await createLoginCode(db.q, { userId: alice, challenge, name: "x" });
  await db.q("update cli_login_codes set expires_at = now() - interval '1 second'");
  await assert.rejects(exchangeLoginCode(db.q, { code, verifier }), /expired/);
  await assert.rejects(createLoginCode(db.q, { userId: alice, challenge: "short", name: "x" }), /challenge/);
  await assert.rejects(exchangeLoginCode(db.q, { code: 1, verifier }), /expired/);
});

test("relay login: browsers can't read or write login codes", async () => {
  const db = await freshDb();
  const alice = await addUser(db, "alice@example.com");
  await createLoginCode(db.q, { userId: alice, challenge: pkce().challenge, name: "x" });
  assert.equal((await db.as(alice, (q) => q("select * from cli_login_codes"))).length, 0);
  await assert.rejects(db.as(alice, (q) => q("insert into cli_login_codes (code_hash, user_id, challenge, name) values ('a', $1, 'b', 'c')", [alice])));
});
