// Capture tokens, the server half: what lets the relay toolbar on a website snap into
// a cloud project without the relay CLI. See
// supabase/migrations/20261207000000_capture_tokens.sql and client/relay.js (cloud mode).
//
// A token is pinned to one project and one origin (the site's page that asked for it),
// lasts 12 hours, and only works on the /api/capture/* routes. `q(text, params)` runs
// a query (postgres.js or PGlite).
import { createHash, randomBytes } from "node:crypto";

const sha256hex = (s) => createHash("sha256").update(s).digest("hex");
const fail = (status, message) => Object.assign(new Error(message), { status });

/** "https://example.com" from a page's origin; null if it isn't a plain http(s) origin. */
export function cleanOrigin(origin) {
  try {
    const u = new URL(String(origin));
    if ((u.protocol !== "https:" && u.protocol !== "http:") || u.origin !== String(origin)) return null;
    return u.origin;
  } catch {
    return null;
  }
}

/**
 * A new token for `origin` to add snapshots to `projectId` as `userId`. The caller
 * must already have checked that the user can edit the project.
 * @param {(text: string, params?: unknown[]) => Promise<any[]>} q
 * @param {{ userId: string, projectId: string, origin: string }} a
 */
export async function createCaptureToken(q, { userId, projectId, origin }) {
  const o = cleanOrigin(origin);
  if (!o) throw fail(400, "That isn't a website address relay can connect to");
  const token = `rct_${randomBytes(32).toString("base64url")}`;
  await q("delete from capture_tokens where user_id = $1 and (expires_at < now() or revoked_at is not null)", [userId]);
  const [row] = await q(
    "insert into capture_tokens (token_hash, user_id, project_id, origin) values ($1, $2, $3, $4) returning id, expires_at",
    [sha256hex(token), userId, projectId, o],
  );
  return { token, id: row.id, expiresAt: new Date(row.expires_at).toISOString() };
}

/**
 * Who a request with this token is, if the token is live and it's coming from the
 * origin it was made for. Also checks the user can still edit the project.
 * @param {(text: string, params?: unknown[]) => Promise<any[]>} q
 * @param {{ token: string, origin: string | null }} a
 * @returns {Promise<{ userId: string, projectId: string, orgId: string, origin: string }>}
 */
export async function checkCaptureToken(q, { token, origin }) {
  const gone = () => fail(401, "Reconnect relay to keep snapping");
  if (typeof token !== "string" || !token.startsWith("rct_")) throw gone();
  const [row] = await q(
    `update capture_tokens t set last_used_at = now()
       from projects p
       join memberships m on m.org_id = p.org_id
      where t.token_hash = $1 and t.revoked_at is null and t.expires_at > now()
        and p.id = t.project_id and m.user_id = t.user_id and m.role in ('owner', 'editor')
      returning t.user_id, t.project_id, t.origin, p.org_id`,
    [sha256hex(token)],
  );
  if (!row) throw gone();
  // Pinned to the site it was given to: a copied token doesn't work from another page.
  if (row.origin !== origin) throw fail(403, "This connection is for another website");
  return { userId: row.user_id, projectId: row.project_id, orgId: row.org_id, origin: row.origin };
}

/** Disconnect: the token stops working. */
export async function revokeCaptureToken(q, token) {
  if (typeof token !== "string") return;
  await q("update capture_tokens set revoked_at = now() where token_hash = $1 and revoked_at is null", [sha256hex(token)]);
}
