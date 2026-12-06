// relay login, the server half: one-time codes the browser hands to the CLI, swapped
// for API tokens. `q(text, params)` runs a query (postgres.js or PGlite). See
// supabase/migrations/20261206000000_cli_login.sql and bin/cloud.js.
import { createHash, randomBytes } from "node:crypto";

export const sha256hex = (s) => createHash("sha256").update(s).digest("hex");
export const sha256url = (s) => createHash("sha256").update(s).digest("base64url");
const CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/;

/**
 * The browser approved: a code for the CLI waiting at 127.0.0.1.
 * @param {(text: string, params?: unknown[]) => Promise<any[]>} q
 * @param {{ userId: string, challenge: string, name: string }} a
 */
export async function createLoginCode(q, { userId, challenge, name }) {
  if (!CHALLENGE_RE.test(challenge || "")) throw Object.assign(new Error("Bad challenge"), { status: 400 });
  const code = randomBytes(24).toString("base64url");
  const label = String(name || "").replace(/[^\w .:@()'’-]/g, "").trim().slice(0, 80) || "relay CLI";
  await q("delete from cli_login_codes where expires_at < now()");
  await q("insert into cli_login_codes (code_hash, user_id, challenge, name) values ($1, $2, $3, $4)", [sha256hex(code), userId, challenge, label]);
  return code;
}

/**
 * The CLI swaps the code and its verifier for a token. Codes work once.
 * @param {(text: string, params?: unknown[]) => Promise<any[]>} q
 * @param {{ code: string, verifier: string }} a
 */
export async function exchangeLoginCode(q, { code, verifier }) {
  const fail = () => Object.assign(new Error("That sign-in has expired. Run `relay login` again."), { status: 400 });
  if (typeof code !== "string" || typeof verifier !== "string" || verifier.length < 43 || verifier.length > 128) throw fail();
  const [row] = await q("delete from cli_login_codes where code_hash = $1 returning user_id, challenge, name, expires_at > now() as live", [sha256hex(code)]);
  if (!row || !row.live || row.challenge !== sha256url(verifier)) throw fail();
  const token = `rly_${randomBytes(32).toString("base64url")}`;
  const [t] = await q("insert into api_tokens (user_id, name, token_hash) values ($1, $2, $3) returning id", [row.user_id, row.name, sha256hex(token)]);
  const [p] = await q("select email from profiles where id = $1", [row.user_id]);
  return { token, tokenId: t.id, email: p?.email ?? null };
}
