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

// Editors, admins and owners change anything. Commenters add and edit annotations, and
// comment (see checkComment).
export function allowed(role, op) {
  if (op.entity === "threads" || op.entity === "comments") return ROLES.includes(role);
  if (role === "owner" || role === "admin" || role === "editor") return true;
  if (role === "commenter") return op.entity === "annotations";
  return false;
}

// Comments carry who wrote them and when, set here (never by the client). Anyone who
// can comment starts threads, replies and resolves; only a comment's author edits it;
// its author or an editor deletes it (a thread too). Returns an error, or null after
// stamping the op's fields.
export function checkComment(op, state, { role, userId, now = new Date().toISOString() }) {
  if (op.entity !== "threads" && op.entity !== "comments") return null;
  if (!userId) return "sign in to comment";
  const manager = role === "owner" || role === "admin" || role === "editor";
  const cur = state[op.entity]?.[op.id];
  const mine = cur && cur.author === userId;
  const f = op.fields || {};
  if ("author" in f && op.kind !== "create") return "not allowed";
  if ("createdAt" in f && op.kind !== "create") return "not allowed";
  if (op.kind === "create") {
    if (cur) return "already exists";
    if (op.entity === "threads") {
      if (!state.pages?.[f.pageId] || state.pages[f.pageId].deleted) return "no such page";
      if (!f.at) return "missing position";
      op.fields = { pageId: f.pageId, at: f.at, author: userId, createdAt: now };
    } else {
      const t = state.threads?.[f.threadId];
      if (!t || t.deleted) return "no such thread";
      if (typeof f.text !== "string") return "missing text";
      op.fields = { threadId: f.threadId, text: f.text, ...(f.mentions?.length ? { mentions: mentionsOf(f) } : {}), author: userId, createdAt: now };
    }
    return null;
  }
  if (!cur || cur.deleted) return op.kind === "restore" && manager ? null : "no such comment";
  if (op.kind === "delete") return mine || manager ? null : "not allowed";
  if (op.kind === "restore") return manager ? null : "not allowed";
  // patch
  if (op.entity === "threads") {
    const keys = Object.keys(f);
    if ("resolvedBy" in f || "resolvedAt" in f) return "not allowed"; // set below
    if (keys.some((k) => k !== "resolved" && !(mine || manager))) return "not allowed"; // moving it: its author or an editor
    if ("resolved" in f && !!f.resolved !== !!cur.resolved) op.fields = { ...f, resolvedBy: f.resolved ? userId : null, resolvedAt: f.resolved ? now : null };
    return null;
  }
  if (!mine) return "not allowed";
  if (typeof f.text !== "string" || Object.keys(f).some((k) => k !== "text" && k !== "mentions")) return "not allowed";
  op.fields = { text: f.text, ...("mentions" in f ? { mentions: f.mentions?.length ? mentionsOf(f) : null } : {}), editedAt: now };
  return null;
}

const mentionsOf = (f) => f.mentions.map(({ id, name }) => ({ id, name }));

/**
 * @param {{ tx: (fn: (q: (sql: string, params?: unknown[]) => Promise<any[]>) => Promise<any>) => Promise<any> }} db
 * @param {{ projectId: string, userId?: string | null, clientId?: string, role: string, ops: any[] }} batch
 * @returns {Promise<{ accepted: { seq: number, op: any, tagged?: string[], resolved?: boolean }[], rejected: { opId?: string, error: string }[], seq: number }>}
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
      const commentErr = checkComment(op, state, { role, userId });
      if (commentErr) {
        rejected.push({ opId: op.opId, error: commentErr });
        continue;
      }
      seen.add(op.opId);
      const clean = { opId: op.opId, clientId: String(clientId || op.clientId || "").slice(0, 64), kind: op.kind, entity: op.entity, id: op.id, ...(op.fields ? { fields: op.fields } : {}) };
      // Who an edit newly tags, so they hear about it and those tagged before don't again.
      const before = op.entity === "comments" && op.kind === "patch" ? (state.comments[op.id].mentions || []).map((m) => m.id) : [];
      const tagged = op.entity === "comments" && op.kind === "patch" ? (op.fields.mentions || []).map((m) => m.id).filter((id) => !before.includes(id)) : [];
      const resolved = op.entity === "threads" && op.kind === "patch" && !!op.fields.resolvedBy; // just now, not again
      applyOp(state, clean);
      accepted.push({ seq: ++seq, op: clean, ...(tagged.length ? { tagged } : {}), ...(resolved ? { resolved } : {}) });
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

// Who hears about a new comment (by email): on a new thread, the file's creator; on a
// reply, everyone already in the thread (who started it, who replied, who was tagged).
// Whoever the comment tags is in `tagged` instead, so they're told that; an edit tells
// only those it newly tags. Resolving a thread tells everyone in it. Never the person who wrote it. `state` is after the batch; `entries` the accepted ones. The caller
// still checks each person can see the file and wants these emails.
export function commentNotices(state, entries, { creator = null } = {}) {
  const out = [];
  const inThread = (t, comments) => [t.author, ...comments.flatMap((x) => [x.author, ...(x.mentions || []).map((m) => m.id)])].filter(Boolean);
  for (const { op, tagged: added, resolved } of entries) {
    if (resolved) {
      const t = state.threads?.[op.id];
      if (!t || t.deleted || !t.resolved) continue;
      const to = new Set(inThread(t, Object.values(state.comments || {}).filter((x) => x.threadId === t.id && !x.deleted)));
      to.delete(t.resolvedBy);
      if (to.size) out.push({ commentId: `resolved:${t.id}`, threadId: t.id, author: t.resolvedBy, isResolved: true, to: [...to], tagged: [] });
      continue;
    }
    const isEdit = op.kind === "patch" && !!added?.length;
    if (op.entity !== "comments" || !(op.kind === "create" || isEdit)) continue;
    const c = state.comments?.[op.id];
    const t = c && state.threads?.[c.threadId];
    if (!c || !t || t.deleted || c.deleted) continue;
    const earlier = Object.values(state.comments).filter((x) => x.threadId === t.id && x.id !== c.id && !x.deleted && x.createdAt <= c.createdAt);
    const isReply = earlier.length > 0;
    const tagged = new Set(isEdit ? added : (c.mentions || []).map((m) => m.id));
    tagged.delete(c.author);
    const to = new Set(isEdit ? [] : isReply ? inThread(t, earlier) : [creator]);
    for (const id of tagged) to.delete(id);
    to.delete(c.author);
    to.delete(null);
    to.delete(undefined);
    if (to.size || tagged.size) out.push({ commentId: c.id, threadId: t.id, author: c.author, text: c.text, mentions: c.mentions || [], isReply, isEdit, to: [...to], tagged: [...tagged] });
  }
  return out;
}
