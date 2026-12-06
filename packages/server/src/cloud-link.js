// Linking a project folder to a relay cloud project (`relay link`), and sending its
// snapshots there.
//
// Links are per computer, kept next to the sign-in (cloud-config.js), keyed by the
// project folder: { "/Users/me/checklists": { url, projectId, name } }.
//
// A linked folder's snapshots go to the cloud instead of <project>.relay/snaps. Each
// one waits in <project>.relay/outbox/ until it's uploaded, so nothing is lost when
// you're offline or signed out: the outbox is retried, oldest first.
import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { cloudFetch, configDir, readAuth } from "./cloud-config.js";
import { keyBetween, newOpId, pagesInOrder, toV2 } from "../../core/src/index.js";

const linksFile = () => path.join(configDir(), "projects.json");
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

export async function readLinks() {
  try {
    return JSON.parse(await fs.readFile(linksFile(), "utf8")) || {};
  } catch {
    return {};
  }
}

async function writeLinks(links) {
  await fs.mkdir(configDir(), { recursive: true, mode: 0o700 });
  const tmp = `${linksFile()}.${process.pid}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(links, null, 2), { mode: 0o600 });
  await fs.rename(tmp, linksFile());
}

/** @returns {Promise<{ url: string, projectId: string, name: string } | null>} */
export async function linkFor(root) {
  return (await readLinks())[path.resolve(root)] || null;
}

export async function setLink(root, link) {
  const links = await readLinks();
  if (link) links[path.resolve(root)] = link;
  else delete links[path.resolve(root)];
  await writeLinks(links);
}

export const projectUrl = (link) => `${link.url}/p/${link.projectId}`;

// The signed-in account, if it's for the cloud the folder is linked to.
async function authFor(link) {
  const auth = await readAuth();
  if (!auth) throw Object.assign(new Error("Not signed in. Run `relay login`."), { status: 401 });
  if (auth.url !== link.url) throw Object.assign(new Error(`Signed in to ${auth.url}, but this folder is linked to ${link.url}. Run \`relay login --cloud ${link.url}\`.`), { status: 401 });
  return auth;
}

/** The project's pages, in the shape the toolbar reads from /api/canvas. */
export async function cloudPages(link) {
  const auth = await authFor(link);
  const { state, prefs } = await cloudFetch(auth, `/api/projects/${link.projectId}/state`);
  const doc = toV2(state, prefs);
  return { pages: doc.pages.map((p) => ({ id: p.id, name: p.name })), activePage: doc.activePage };
}

export async function addCloudPage(link, name, id) {
  const auth = await authFor(link);
  const { state } = await cloudFetch(auth, `/api/projects/${link.projectId}/state`);
  const pages = pagesInOrder(state);
  const taken = new Set(pages.map((p) => p.name));
  let title = String(name || "").replace(/\s+/g, " ").trim().slice(0, 80);
  if (!title) {
    let n = pages.length + 1;
    while (taken.has(`Page ${n}`)) n++;
    title = `Page ${n}`;
  }
  const clientId = `cli-${randomBytes(4).toString("hex")}`; // op ids must be unique across every client
  const op = { opId: newOpId(clientId), clientId, kind: "create", entity: "pages", id, fields: { name: title, sortKey: keyBetween(pages.at(-1)?.sortKey ?? null, null) } };
  await cloudFetch(auth, `/api/projects/${link.projectId}/ops`, { method: "POST", body: JSON.stringify({ clientId, ops: [op] }) });
  return { id, name: title };
}

export async function putObject(auth, link, kind, buf, contentType) {
  const sha = sha256(buf);
  const body = kind === "html" ? { html_sha: sha } : { picture_sha: sha };
  const { uploads } = await cloudFetch(auth, `/api/projects/${link.projectId}/snapshots/prepare`, { method: "POST", body: JSON.stringify(body) });
  const up = uploads[kind === "html" ? "html" : "webp"];
  if (up) {
    // Straight to storage with the signed URL; the API only sees the hash.
    const res = await fetch(up.signedUrl, { method: "PUT", headers: { "content-type": contentType }, body: buf });
    if (!res.ok) throw new Error(`Upload failed (${res.status})`);
  }
  return sha;
}

/**
 * Snapshots waiting to go to the cloud: <dir>/outbox/<id>.html + <id>.json.
 * `render(id, file)` takes a picture (a Buffer + {w, h}), or returns null without Chrome.
 */
export class Outbox {
  constructor(dir, { render, log = console.log } = {}) {
    this.dir = path.join(dir, "outbox");
    this.render = render;
    this.log = log;
    this.running = null;
    this.timer = null;
    this.pictures = Promise.resolve();
    this.picturing = new Set();
  }

  async add(record, html) {
    await fs.mkdir(this.dir, { recursive: true });
    await fs.writeFile(path.join(this.dir, `${record.id}.html`), html);
    await fs.writeFile(path.join(this.dir, `${record.id}.json`), JSON.stringify(record, null, 2));
  }

  async pending() {
    const names = await fs.readdir(this.dir).catch(() => []);
    const ids = names.filter((n) => n.endsWith(".json")).map((n) => n.slice(0, -5));
    return ids.sort(); // ids start with a timestamp: oldest first
  }

  /** Upload everything waiting. Resolves to how many went; one run at a time. */
  flush(link) {
    this.running ??= this.#flush(link).finally(() => (this.running = null));
    return this.running;
  }

  async #flush(link) {
    let sent = 0;
    for (const id of await this.pending()) {
      if (this.picturing.has(id)) continue;
      try {
        if (await this.upload(link, id)) sent++;
      } catch (e) {
        this.retryLater(link);
        throw e;
      }
      // The picture follows in the background; until then the cloud canvas shows the live page.
      this.picturing.add(id);
      this.pictures = this.pictures
        .then(() => this.attachPicture(link, id))
        .catch((e) => {
          this.log(`relay: couldn't upload the picture of ${id} yet (${e.message})`);
          this.retryLater(link);
        })
        .finally(() => this.picturing.delete(id));
    }
    return sent;
  }

  /** Resolves once every picture started so far is done (tests, shutdown). */
  settled() {
    return this.pictures;
  }

  retryLater(link) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(link).catch(() => {}), 30_000);
    this.timer.unref?.();
  }

  #files(id) {
    return { html: path.join(this.dir, `${id}.html`), json: path.join(this.dir, `${id}.json`) };
  }

  // The page itself: after this, the snapshot is on everyone's canvas. True if it went now.
  async upload(link, id) {
    const f = this.#files(id);
    const record = JSON.parse(await fs.readFile(f.json, "utf8"));
    if (record.uploaded) return false;
    const auth = await authFor(link);
    const html_sha = await putObject(auth, link, "html", await fs.readFile(f.html), "text/html; charset=utf-8");
    const { page, ...meta } = record;
    await cloudFetch(auth, `/api/projects/${link.projectId}/snapshots`, { method: "POST", body: JSON.stringify({ id, meta, label: meta.label, html_sha, page }) });
    record.uploaded = true;
    await fs.writeFile(f.json, JSON.stringify(record, null, 2));
    this.log(`  ↑ ${id}  uploaded to ${link.name}`);
    return true;
  }

  // Then its picture, if Chrome's around to take one; then it leaves the outbox.
  async attachPicture(link, id) {
    const f = this.#files(id);
    const record = JSON.parse(await fs.readFile(f.json, "utf8").catch(() => "null"));
    if (!record) return;
    const pic = this.render ? await this.render(id, f.html, record).catch(() => null) : null;
    if (pic) {
      const auth = await authFor(link);
      const sha = await putObject(auth, link, "webp", pic.data, "image/webp");
      await cloudFetch(auth, `/api/projects/${link.projectId}/snapshots/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify({ picture: { sha, w: pic.w, h: pic.h, r: pic.r } }),
      });
    }
    await fs.rm(f.html, { force: true });
    await fs.rm(f.json, { force: true });
  }
}
