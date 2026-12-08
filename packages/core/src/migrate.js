// Moving between the canvas's page-shaped document (canvas.json version 2) and the
// entity state (version 3), and turning a change to that document into edit ops.
//
// v2: { version: 2, theme, activePage, deletedPages: [id],
//       pages: [{ id, name, camera, layout: { snapId: {x, y} }, annotations: [...], order?: [snapId] }] }

import { emptyState, ENTITIES, LINK_FIELDS, isWebUrl, pagesInOrder, placementsOn, annotationsOn } from "./model.js";
import { keyBetween, keysBetween } from "./fractional.js";
import { newOpId } from "./ops.js";

const ANN_FIELDS = ENTITIES.annotations.fields.filter((f) => f !== "pageId");

// The document's links ({ prototype, repo }) onto the project; leaves them alone if the
// document has none (older documents), drops ones that aren't web addresses.
function setLinks(project, links) {
  if (!links || typeof links !== "object") return;
  const from = { prototypeUrl: links.prototype, repoUrl: links.repo };
  for (const k of LINK_FIELDS) {
    if (isWebUrl(from[k])) project[k] = from[k];
    else delete project[k];
  }
}

// v1 (one layout, no pages) or v2 → v3 state, plus this user's view preferences
// (which page they were on and each page's camera), which v3 keeps out of the shared state.
export function fromV2(doc) {
  doc = doc || {};
  const pages = Array.isArray(doc.pages) && doc.pages.length
    ? doc.pages
    : [{ id: "p1", name: "Page 1", camera: doc.camera || null, layout: doc.layout || {}, annotations: doc.annotations || [] }];
  const state = emptyState();
  if (doc.theme) state.project.theme = doc.theme;
  setLinks(state.project, doc.links);
  // Locally there's one person, so a saved theme is theirs (see toV2).
  const prefs = { activePage: doc.activePage || null, cameras: {}, ...(doc.theme === "dark" || doc.theme === "light" ? { theme: doc.theme } : {}) };
  const keys = keysBetween(null, null, pages.length);
  pages.forEach((p, i) => {
    if (!p || !p.id) return;
    state.pages[p.id] = { id: p.id, name: p.name || "Untitled", sortKey: keys[i] };
    if (p.camera) prefs.cameras[p.id] = p.camera;
    setPlacements(state, p.id, p.layout || {}, p.order);
    for (const a of p.annotations || []) if (a && a.id) state.annotations[a.id] = annotation(a, p.id);
  });
  for (const id of doc.deletedPages || []) if (typeof id === "string" && !state.pages[id]) state.pages[id] = { id, name: "", sortKey: "", deleted: true };
  return { state, prefs };
}

function annotation(a, pageId) {
  const out = { id: a.id, pageId };
  for (const k of ANN_FIELDS) if (a[k] !== undefined && a[k] !== null) out[k] = structuredClone(a[k]);
  return out;
}

// Placements for one page from its layout and (optional) list order, keeping existing
// sort keys where they're still in order so a reorder only re-keys what moved.
function setPlacements(state, pageId, layout, order) {
  for (const [id, at] of Object.entries(layout)) {
    if (!at || typeof at.x !== "number" || typeof at.y !== "number") continue;
    state.placements[id] = { id, pageId, x: at.x, y: at.y };
  }
  if (Array.isArray(order)) {
    const ids = order.filter((id) => state.placements[id]?.pageId === pageId);
    const keys = orderKeys(ids.map(() => null));
    ids.forEach((id, i) => (state.placements[id].sortKey = keys[i]));
  }
}

// New keys for a list whose items may already have keys (null where not): keeps the
// longest run of existing keys that is still in order, and fills in around them.
export function orderKeys(old) {
  const n = old.length;
  // Longest increasing subsequence of the existing keys (O(n^2): lists are short).
  const len = new Array(n).fill(0);
  const prev = new Array(n).fill(-1);
  let best = -1;
  for (let i = 0; i < n; i++) {
    if (old[i] == null) continue;
    len[i] = 1;
    for (let j = 0; j < i; j++) if (old[j] != null && old[j] < old[i] && len[j] + 1 > len[i]) (len[i] = len[j] + 1), (prev[i] = j);
    if (best < 0 || len[i] > len[best]) best = i;
  }
  const keep = new Set();
  for (let i = best; i >= 0; i = prev[i]) keep.add(i);
  const out = new Array(n).fill(null);
  for (const i of keep) out[i] = old[i];
  for (let i = 0; i < n; ) {
    if (out[i] != null) {
      i++;
      continue;
    }
    let j = i;
    while (j < n && out[j] == null) j++;
    const ks = keysBetween(i > 0 ? out[i - 1] : null, j < n ? out[j] : null, j - i);
    for (let k = i; k < j; k++) out[k] = ks[k - i];
    i = j;
  }
  return out;
}

// v3 state → the canvas's page-shaped document (without per-user cameras unless given).
export function toV2(state, prefs = {}) {
  const pages = pagesInOrder(state).map((p) => {
    const placed = placementsOn(state, p.id);
    const layout = {};
    // Object key order follows the sort order, then the rest.
    for (const pl of placed) layout[pl.id] = { x: pl.x, y: pl.y };
    const keyed = placed.filter((pl) => pl.sortKey);
    const page = {
      id: p.id,
      name: p.name,
      camera: prefs.cameras?.[p.id] || null,
      layout,
      annotations: annotationsOn(state, p.id).map(({ pageId, ...a }) => a),
    };
    if (keyed.length) page.order = keyed.map((pl) => pl.id);
    return page;
  });
  const deletedPages = Object.values(state.pages).filter((p) => p.deleted).map((p) => p.id);
  const ids = new Set(pages.map((p) => p.id));
  return {
    version: 2,
    theme: prefs.theme ?? state.project.theme ?? null, // yours if you've picked one
    ...(state.project.prototypeUrl || state.project.repoUrl ? { links: { prototype: state.project.prototypeUrl ?? null, repo: state.project.repoUrl ?? null } } : {}),
    activePage: prefs.activePage && ids.has(prefs.activePage) ? prefs.activePage : pages[0]?.id,
    deletedPages,
    pages,
  };
}

// The edit ops that turn state `a` into state `b` (both v3). Only what differs, field by
// field, so applying them on top of someone else's newer edits keeps theirs.
export function diff(a, b, clientId = "local") {
  const ops = [];
  const op = (kind, entity, id, fields) => ops.push({ opId: newOpId(clientId), clientId, kind, entity, id, ...(fields ? { fields } : {}) });
  const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  // Project settings.
  const pf = {};
  for (const k of ENTITIES.project.fields) if (!same(a.project[k] ?? null, b.project[k] ?? null)) pf[k] = b.project[k] ?? null;
  if (Object.keys(pf).length) op("patch", "project", "project", pf);
  for (const entity of ["pages", "placements", "annotations", "snapshots"]) {
    const fields = ENTITIES[entity].fields;
    const A = a[entity] || {};
    const B = b[entity] || {};
    for (const [id, eb] of Object.entries(B)) {
      const ea = A[id];
      const pick = (e) => Object.fromEntries(fields.filter((k) => e[k] !== undefined).map((k) => [k, structuredClone(e[k])]));
      if (eb.deleted) {
        if (ea && !ea.deleted) op("delete", entity, id);
        continue;
      }
      if (!ea) {
        op("create", entity, id, pick(eb));
        continue;
      }
      const changed = {};
      for (const k of fields) if (!same(ea[k] ?? null, eb[k] ?? null)) changed[k] = eb[k] ?? null;
      if (ea.deleted) op("restore", entity, id, pick(eb));
      else if (Object.keys(changed).length) op("patch", entity, id, changed);
    }
    // Gone from b entirely: deleted. Except pages and snapshots: a document lists the
    // pages it deleted (deletedPages), and one it doesn't mention may just be new to it.
    if (entity !== "pages" && entity !== "snapshots") for (const [id, ea] of Object.entries(A)) if (!B[id] && !ea.deleted) op("delete", entity, id);
  }
  // A page's delete also takes what's on it; drop the separate deletes for those so the
  // ops read as one change.
  const deadPages = new Set(ops.filter((o) => o.entity === "pages" && o.kind === "delete").map((o) => o.id));
  return ops.filter((o) => !(o.kind === "delete" && o.entity !== "pages" && deadPages.has(a[o.entity]?.[o.id]?.pageId)));
}

// The canvas's document (v2 shape) after an edit → v3 state, keeping the sort keys and
// tombstones `base` already had so the diff against it is minimal.
export function fromV2Over(base, doc) {
  const { state } = fromV2(doc);
  // A document's theme is the viewer's own (prefs), not a change to the project; its
  // links are the project's.
  state.project = structuredClone(base.project);
  setLinks(state.project, doc.links);
  for (const [id, p] of Object.entries(state.pages)) if (base.pages[id] && !p.deleted) p.sortKey = base.pages[id].sortKey;
  // Pages in the document's order: keep keys that still fit, re-key the rest.
  const pageIds = (doc.pages || []).map((p) => p.id).filter((id) => state.pages[id] && !state.pages[id].deleted);
  orderKeys(pageIds.map((id) => base.pages[id]?.sortKey ?? null)).forEach((k, i) => (state.pages[pageIds[i]].sortKey = k));
  for (const p of doc.pages || []) {
    if (!Array.isArray(p.order)) continue;
    const ids = p.order.filter((id) => state.placements[id]?.pageId === p.id);
    const old = ids.map((id) => (base.placements[id]?.pageId === p.id ? base.placements[id].sortKey ?? null : null));
    orderKeys(old).forEach((k, i) => (state.placements[ids[i]].sortKey = k));
  }
  // Tombstones stay tombstones: a document (maybe a stale copy) can't bring back what
  // was deleted. Only an explicit restore op (undo) does that.
  for (const t of ["pages", "placements", "annotations", "snapshots"])
    for (const [id, e] of Object.entries(base[t])) if (e.deleted) state[t][id] = structuredClone(e);
  // Snapshot labels live outside the page document.
  state.snapshots = structuredClone(base.snapshots);
  return state;
}

export { keyBetween };
