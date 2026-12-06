// `relay upload`: moves a folder's local relay project (<project>.relay/) into a cloud
// project: its snapshots (pages and pictures), pages, where everything sits, and notes.
//
// Safe to run again: files are stored by hash (already-uploaded ones are skipped),
// snapshot ids are kept, and local page ids map to the same cloud ids every time, so
// a second run adds only what's new. The local folder is left as it is.
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { fromV2 } from "../../core/src/index.js";
import { cloudFetch } from "./cloud-config.js";
import { putObject } from "./cloud-link.js";

const ID_RE = /^[a-z0-9-]{1,64}$/;
const CHUNK = 40; // snapshots per import request (each is checked against its hash)

/** What's in the folder's local project, for the summary shown before uploading. */
export async function readLocalProject(root) {
  const dir = path.join(root, `${path.basename(root)}.relay`);
  const snapsDir = path.join(dir, "snaps");
  const doc = JSON.parse(await fs.readFile(path.join(dir, "canvas.json"), "utf8").catch(() => "null"));
  const { state } = fromV2(doc || {});
  const snapshots = [];
  for (const name of (await fs.readdir(snapsDir).catch(() => [])).filter((n) => n.endsWith(".json")).sort()) {
    const id = name.slice(0, -5);
    if (!ID_RE.test(id)) continue;
    const meta = JSON.parse(await fs.readFile(path.join(snapsDir, name), "utf8").catch(() => "null"));
    const html = path.join(snapsDir, `${id}.html`);
    const stat = await fs.stat(html).catch(() => null);
    if (!meta || !stat) continue;
    const picture = path.join(snapsDir, `${id}.webp`);
    const pic = await fs.stat(picture).catch(() => null);
    snapshots.push({ id, meta, html, picture: pic ? picture : null, bytes: stat.size + (pic?.size || 0) });
  }
  const have = new Set(snapshots.map((s) => s.id));
  const pages = Object.values(state.pages).filter((p) => !p.deleted);
  const origins = new Map();
  for (const s of snapshots) {
    let o = "unknown";
    try {
      o = new URL(s.meta.url).origin;
    } catch {}
    origins.set(o, (origins.get(o) || 0) + 1);
  }
  return {
    dir,
    state,
    snapshots,
    pages: pages.length,
    placed: Object.values(state.placements).filter((p) => have.has(p.id)).length,
    notes: Object.values(state.annotations).length,
    bytes: snapshots.reduce((n, s) => n + s.bytes, 0),
    origins: [...origins.entries()].sort((a, b) => b[1] - a[1]),
  };
}

// The same local page always becomes the same cloud page (so a rerun doesn't add it
// twice), and never one the cloud project already has (local "p1" ≠ the cloud's "p1").
const cloudPageId = (projectId, root, pageId) => `p${createHash("sha256").update(`${projectId}\n${path.resolve(root)}\n${pageId}`).digest("hex").slice(0, 10)}`;

/** The local state with page ids mapped to their cloud ids; placements only for snapshots that exist. */
export function stateForCloud(local, projectId, root, takenNames = []) {
  const map = (id) => cloudPageId(projectId, root, id);
  const have = new Set(local.snapshots.map((s) => s.id));
  const s = local.state;
  const out = { version: 3, project: { ...s.project }, pages: {}, placements: {}, snapshots: {}, annotations: {} };
  // A name the cloud project already uses ("Page 1") gets the folder's name added.
  const taken = new Set(takenNames);
  for (const p of Object.values(s.pages)) {
    if (p.deleted) continue;
    const name = taken.has(p.name) ? `${p.name} (${path.basename(root)})` : p.name;
    out.pages[map(p.id)] = { ...p, id: map(p.id), name };
  }
  for (const p of Object.values(s.placements)) if (have.has(p.id) && out.pages[map(p.pageId)]) out.placements[p.id] = { ...p, pageId: map(p.pageId) };
  for (const a of Object.values(s.annotations)) if (out.pages[map(a.pageId)]) out.annotations[a.id] = { ...a, pageId: map(a.pageId) };
  return out;
}

async function inParallel(items, n, fn) {
  let next = 0;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      await fn(items[i], i);
    }
  });
  await Promise.all(workers);
}

/**
 * Upload everything, then import it. `progress(done, total)` is called as files go up.
 * @returns {Promise<{ snapshots: number, ops: number }>}
 */
export async function uploadProject(auth, link, root, local, { progress = () => {} } = {}) {
  const files = new Map(); // snapshot id → { html_sha, picture_sha }
  let done = 0;
  await inParallel(local.snapshots, 4, async (s) => {
    const html_sha = await putObject(auth, link, "html", await fs.readFile(s.html), "text/html; charset=utf-8");
    const picture_sha = s.picture ? await putObject(auth, link, "webp", await fs.readFile(s.picture), "image/webp") : null;
    files.set(s.id, { html_sha, picture_sha });
    progress(++done, local.snapshots.length);
  });

  const base = `/api/projects/${link.projectId}/import`;
  // Pages, positions and notes first (one transaction on the server), so when each
  // snapshot arrives on open canvases it already has its place.
  const { state: current } = await cloudFetch(auth, `/api/projects/${link.projectId}/state`);
  const names = Object.values(current.pages).filter((p) => !p.deleted).map((p) => p.name);
  const { ops } = await cloudFetch(auth, base, { method: "POST", body: JSON.stringify({ state: stateForCloud(local, link.projectId, root, names), snapshots: [] }) });
  const empty = { version: 3, project: {}, pages: {}, placements: {}, snapshots: {}, annotations: {} };
  let snapshots = 0;
  for (let i = 0; i < local.snapshots.length; i += CHUNK) {
    const batch = local.snapshots.slice(i, i + CHUNK).map((s) => {
      const { page, ...meta } = s.meta;
      return { id: s.id, meta, label: meta.label || "", ...files.get(s.id) };
    });
    snapshots += (await cloudFetch(auth, base, { method: "POST", body: JSON.stringify({ state: empty, snapshots: batch }) })).snapshots;
  }
  await fs.writeFile(
    path.join(local.dir, "MOVED.json"),
    JSON.stringify({ to: `${link.url}/p/${link.projectId}`, project: link.name, snapshots, at: new Date().toISOString() }, null, 2),
  );
  return { snapshots, ops };
}
