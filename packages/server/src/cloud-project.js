// A cloud project's edits: who may make which, and applying them in one order.
//
// The database is the source of truth (supabase/migrations). Ops for a project are
// applied one batch at a time: the project's row is locked, each op is checked and
// applied to its state with packages/core's reducer, numbered, and logged, all in one
// transaction. The caller broadcasts the accepted entries afterwards.
//
// `db` is anything with tx(fn), where fn gets q(sql, params) → rows. The web app wraps
// postgres.js; tests wrap PGlite.

import { validateOp, applyOp } from "../../core/src/index.js";

export const ROLES = ["commenter", "editor", "admin", "owner"];

// Editors, admins and owners change anything. Commenters only add and edit annotations
// (comments); comment threads with authors come with publishing (P2).
export function allowed(role, op) {
  if (role === "owner" || role === "admin" || role === "editor") return true;
  if (role === "commenter") return op.entity === "annotations";
  return false;
}

/**
 * @param {{ tx: (fn: (q: (sql: string, params?: unknown[]) => Promise<any[]>) => Promise<any>) => Promise<any> }} db
 * @param {{ projectId: string, userId?: string | null, clientId?: string, role: string, ops: any[] }} batch
 * @returns {Promise<{ accepted: { seq: number, op: any }[], rejected: { opId?: string, error: string }[], seq: number }>}
 */
export async function applyBatch(db, { projectId, userId = null, clientId = "", role, ops }) {
  if (!Array.isArray(ops)) ops = [];
  return db.tx(async (q) => {
    const [project] = await q("select state, seq from projects where id = $1 for update", [projectId]);
    if (!project) {
      const err = new Error("No such project");
      err.status = 404;
      throw err;
    }
    const state = typeof project.state === "string" ? JSON.parse(project.state) : project.state;
    let seq = Number(project.seq);
    const ids = ops.map((o) => o?.opId).filter((x) => typeof x === "string");
    const seen = new Set(
      ids.length ? (await q("select op_id from ops where project_id = $1 and op_id = any($2::text[])", [projectId, ids])).map((r) => r.op_id) : [],
    );
    const accepted = [];
    const rejected = [];
    for (const op of ops) {
      const err = validateOp(op);
      if (err) {
        rejected.push({ opId: op?.opId, error: err });
        continue;
      }
      if (!allowed(role, op)) {
        rejected.push({ opId: op.opId, error: "not allowed" });
        continue;
      }
      if (seen.has(op.opId)) continue; // a resend: already applied
      seen.add(op.opId);
      const clean = { opId: op.opId, clientId: String(clientId || op.clientId || "").slice(0, 64), kind: op.kind, entity: op.entity, id: op.id, ...(op.fields ? { fields: op.fields } : {}) };
      applyOp(state, clean);
      accepted.push({ seq: ++seq, op: clean });
    }
    if (accepted.length) {
      // JSON goes in as text and is cast: postgres.js would otherwise encode the
      // string a second time for a jsonb parameter, storing a JSON string.
      for (const e of accepted)
        await q("insert into ops (project_id, seq, op_id, user_id, op) values ($1, $2, $3, $4, $5::text::jsonb)", [projectId, e.seq, e.op.opId, userId, JSON.stringify(e.op)]);
      await q("update projects set state = $2::text::jsonb, seq = $3, updated_at = now() where id = $1", [projectId, JSON.stringify(state), seq]);
    }
    return { accepted, rejected, seq };
  });
}

/**
 * Ops after `since`, or null if the log doesn't go back that far.
 * @param {{ tx: Function }} db
 * @param {string} projectId
 * @param {number} since
 * @returns {Promise<{ seq: number, op: any }[] | null>}
 */
export async function opsSince(db, projectId, since, limit = 2000) {
  return db.tx(async (q) => {
    const [project] = await q("select seq from projects where id = $1", [projectId]);
    if (!project) return null;
    if (since >= Number(project.seq)) return [];
    const rows = await q("select seq, op from ops where project_id = $1 and seq > $2 order by seq limit $3", [projectId, since, limit]);
    if (!rows.length || Number(rows[0].seq) !== since + 1) return null; // pruned: reload the state
    return rows.map((r) => ({ seq: Number(r.seq), op: typeof r.op === "string" ? JSON.parse(r.op) : r.op }));
  });
}
