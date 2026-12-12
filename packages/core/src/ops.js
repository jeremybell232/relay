// Edit operations: the only way state changes, locally and on the server.
//
//   { opId, clientId, kind: "create" | "patch" | "delete" | "restore", entity, id, fields? }
//
// Rules (the same everywhere, so every copy of a project ends up identical once it has
// applied the same operations in the server's order):
// - create: adds the entity. If it already exists (a resend, or two people creating
//   the same id) it acts like patch.
// - patch: sets the given fields. Ignored on a deleted or missing entity (a delete
//   beats any edit that arrives after it).
// - delete: marks it deleted (a tombstone). Deleting a page also deletes what's on it.
// - restore: clears the mark, and puts back fields given with it.
// Later operations win, field by field.

import { ENTITIES, LINK_FIELDS, MAX_COMMENT, emptyState, isWebUrl } from "./model.js";
import { validMentions } from "./mentions.js";

const clone = (v) => (v === undefined ? undefined : structuredClone(v));
let counter = 0;
const rand = () => Math.random().toString(36).slice(2, 10);
export const newId = (prefix = "") => prefix + rand();
export const newOpId = (clientId) => `${clientId}:${Date.now().toString(36)}:${(counter++).toString(36)}`;

export function validateOp(op) {
  if (!op || typeof op !== "object") return "not an object";
  if (typeof op.opId !== "string" || !op.opId) return "missing opId";
  if (!["create", "patch", "delete", "restore"].includes(op.kind)) return `bad kind ${op.kind}`;
  const def = ENTITIES[op.entity];
  if (!def) return `bad entity ${op.entity}`;
  if (!def.singleton && (typeof op.id !== "string" || !/^[\w-]{1,64}$/.test(op.id))) return "bad id";
  if (op.fields !== undefined) {
    if (typeof op.fields !== "object" || Array.isArray(op.fields) || op.fields === null) return "bad fields";
    for (const k of Object.keys(op.fields)) if (!def.fields.includes(k)) return `unknown field ${op.entity}.${k}`;
  }
  if ((op.kind === "create" || op.kind === "patch") && !op.fields) return "missing fields";
  if (def.singleton && op.kind !== "patch") return "only patch applies to project";
  if (op.entity === "comments" && op.fields && "text" in op.fields && (typeof op.fields.text !== "string" || !op.fields.text.trim() || op.fields.text.length > MAX_COMMENT)) return "bad comment text";
  if (op.entity === "comments" && op.fields?.mentions != null && !validMentions(op.fields.mentions)) return "bad mentions";
  if (op.entity === "threads" && op.fields?.at !== undefined && (typeof op.fields.at !== "object" || op.fields.at === null)) return "bad thread position";
  if (op.entity === "project")
    for (const k of LINK_FIELDS) if (op.fields[k] != null && !isWebUrl(op.fields[k])) return `bad link ${k}`;
  return null;
}

// A field set to null is removed ("unset"), so undoing the first edit of a field
// leaves the entity exactly as it was.
function assign(target, fields) {
  for (const [k, v] of Object.entries(fields)) {
    if (v === null || v === undefined) delete target[k];
    else target[k] = clone(v);
  }
}

// Applies one op to state in place. Returns true if anything changed.
export function applyOp(state, op) {
  const def = ENTITIES[op.entity];
  if (def.singleton) {
    assign(state[op.entity], op.fields);
    return true;
  }
  const table = (state[op.entity] ||= {}); // states from before an entity existed
  const cur = table[op.id];
  switch (op.kind) {
    case "create":
      if (cur) {
        if (cur.deleted) return false;
        assign(cur, op.fields);
      } else assign((table[op.id] = { id: op.id }), op.fields);
      return true;
    case "patch":
      if (!cur || cur.deleted) return false;
      assign(cur, op.fields);
      return true;
    case "delete":
      if (!cur || cur.deleted) return false;
      cur.deleted = true;
      if (op.entity === "pages") {
        // What's on a deleted page goes with it.
        for (const t of ["placements", "annotations", "threads"]) for (const e of Object.values(state[t] || {})) if (e.pageId === op.id && !e.deleted) e.deleted = true;
      }
      return true;
    case "restore":
      if (!cur) {
        if (!op.fields) return false;
        assign((table[op.id] = { id: op.id }), op.fields);
        return true;
      }
      delete cur.deleted;
      if (op.fields) assign(cur, op.fields);
      return true;
  }
  return false;
}

export function applyOps(state, ops) {
  for (const op of ops) applyOp(state, op);
  return state;
}

export const replay = (ops, from = emptyState()) => applyOps(structuredClone(from), ops);

// The ops that undo `ops`, given the state just before them. Applying ops and then
// invert(ops) gets back to `before` (for everything those ops touched).
export function invert(ops, before, clientId = "undo") {
  const s = structuredClone(before);
  const out = [];
  for (const op of ops) {
    const def = ENTITIES[op.entity];
    const cur = def.singleton ? s[op.entity] : s[op.entity][op.id];
    const mk = (kind, fields) => ({ opId: newOpId(clientId), clientId, kind, entity: op.entity, id: op.id, ...(fields ? { fields } : {}) });
    const pick = (obj, keys) => Object.fromEntries(keys.map((k) => [k, obj?.[k] === undefined ? null : clone(obj[k])]));
    let inv = [];
    if (def.singleton) inv = [mk("patch", pick(cur, Object.keys(op.fields)))];
    else if (op.kind === "create") {
      if (!cur) inv = [mk("delete")];
      else if (cur.deleted) inv = [];
      else inv = [mk("patch", pick(cur, Object.keys(op.fields)))];
    } else if (op.kind === "patch") {
      if (cur && !cur.deleted) inv = [mk("patch", pick(cur, Object.keys(op.fields)))];
    } else if (op.kind === "delete") {
      if (cur && !cur.deleted) {
        // Restore it as it was; deleting a page also took what was on it.
        inv = [mk("restore", fieldsOf(cur, def))];
        if (op.entity === "pages")
          for (const t of ["placements", "annotations", "threads"])
            for (const e of Object.values(s[t] || {}))
              if (e.pageId === op.id && !e.deleted) inv.push({ ...mk("restore", fieldsOf(e, ENTITIES[t])), entity: t, id: e.id });
      }
    } else if (op.kind === "restore") {
      if (!cur) inv = [mk("delete")];
      else if (cur.deleted) inv = [mk("delete")];
      else if (op.fields) inv = [mk("patch", pick(cur, Object.keys(op.fields)))];
    }
    out.unshift(...inv);
    applyOp(s, op);
  }
  return out;
}
const fieldsOf = (e, def) => Object.fromEntries(def.fields.filter((k) => e[k] !== undefined).map((k) => [k, clone(e[k])]));
