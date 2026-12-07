// Capture tokens, the server half: what lets the relay toolbar on a website snap into
// a cloud project without the relay CLI. See
// supabase/migrations/20261207000000_capture_tokens.sql and client/relay.js (cloud mode).
//
// A token is pinned to one project and one origin, and only works on the
// /api/capture/* routes. The origin is either
//   - a website (the page that loaded the toolbar and asked for it): 12 hours, and
//     only from that website, or
//   - relay's browser extension (chrome-extension://<id>, apps/extension), which snaps
//     whatever sites you click it on: 30 days, and only from the extension.
// `q(text, params)` runs a query (postgres.js or PGlite).
import { createHash, randomBytes } from "node:crypto";

const sha256hex = (s) => createHash("sha256").update(s).digest("hex");
const fail = (status, message) => Object.assign(new Error(message), { status });

// relay's own extensions: the unpacked development build (its key is in
// apps/extension/manifest.json) and, once published, the store builds.
export const EXTENSION_IDS = [
  "kggbbhoakbhbfjhmbekclligndiemaeo", // development build (unpacked, with its key)
  "hminfifaglcghcbgfkobbpibpkelnfne", // Chrome Web Store
];
const EXTENSION_RE = /^chrome-extension:\/\/([a-p]{32})$/;
export const isExtension = (origin) => EXTENSION_RE.test(String(origin));

/** Is extension version `v` ("0.2.0") older than `min`? */
export function olderThan(v, min) {
  const parts = (x) => String(x).split(".").map((n) => parseInt(n, 10) || 0);
  const [a, b] = [parts(v), parts(min)];
  for (let i = 0; i < 3; i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) < (b[i] || 0);
  return false;
}

/**
 * "https://example.com" from a page's origin, or relay's extension's origin; null if
 * it's neither.
 */
export function cleanOrigin(origin) {
  const ext = EXTENSION_RE.exec(String(origin));
  if (ext) return EXTENSION_IDS.includes(ext[1]) ? ext[0] : null;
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
    "insert into capture_tokens (token_hash, user_id, project_id, origin, expires_at) values ($1, $2, $3, $4, now() + $5::interval) returning id, expires_at",
    [sha256hex(token), userId, projectId, o, isExtension(o) ? "30 days" : "12 hours"],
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
        and p.id = t.project_id and p.deleted_at is null and m.user_id = t.user_id and m.role in ('owner', 'editor')
      returning t.user_id, t.project_id, t.origin, p.org_id`,
    [sha256hex(token)],
  );
  if (!row) throw gone();
  // Pinned to the site it was given to: a copied token doesn't work from another page.
  // The extension calls from its background worker, which some requests send without
  // an Origin; no web page can claim the extension's origin.
  const ok = row.origin === origin || (isExtension(row.origin) && origin == null);
  if (!ok) throw fail(403, isExtension(row.origin) ? "This connection is for the relay extension" : "This connection is for another website");
  return { userId: row.user_id, projectId: row.project_id, orgId: row.org_id, origin: row.origin };
}

/** Signing out: every connection the user made (extension and websites) stops working. */
export async function revokeUserCaptureTokens(q, userId) {
  await q("update capture_tokens set revoked_at = now() where user_id = $1 and revoked_at is null", [userId]);
}

/** Disconnect: the token stops working. */
export async function revokeCaptureToken(q, token) {
  if (typeof token !== "string") return;
  await q("update capture_tokens set revoked_at = now() where token_hash = $1 and revoked_at is null", [sha256hex(token)]);
}
