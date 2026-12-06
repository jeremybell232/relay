// A local project's shared state (pages, positions, annotations) and its edit log.
//
// The state lives in memory as entities (see packages/core) and is written to
// canvas.json in the page-shaped version 2 format that the static canvas.html and the
// skills read. Edits arrive as ops; each accepted op gets the next sequence number and
// is kept in a short in-memory log, so a tab that missed some can catch up.

import fs from "node:fs/promises";
import { fromV2, toV2, fromV2Over, diff, validateOp, applyOp, newOpId, keyBetween } from "../../core/src/index.js";

const LOG_MAX = 5000;

export class LocalProject {
  constructor(file) {
    this.file = file;
    this.state = null;
    this.prefs = { activePage: null, cameras: {} };
    this.seq = 0;
    this.log = []; // [{ seq, op }]
    this.listeners = new Set();
    this.queue = Promise.resolve();
  }

  async load() {
    const raw = await fs.readFile(this.file, "utf8").catch(() => null);
    let doc = null;
    try {
      doc = raw ? JSON.parse(raw) : null;
    } catch {
      // A broken file isn't overwritten until something changes; keep a copy anyway.
      await fs.copyFile(this.file, `${this.file}.broken-${Date.now()}`).catch(() => {});
    }
    const { state, prefs } = fromV2(doc || {});
    this.state = state;
    this.prefs = prefs;
    return this;
  }

  // Everything is written one change at a time, in order.
  lock(fn) {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => {});
    return run;
  }

  // Applies ops from a client. Bad ops are refused (and reported); the rest are applied
  // in order, logged, written and announced.
  submit(clientId, ops) {
    return this.lock(() => this.apply(clientId, ops));
  }

  async apply(clientId, ops) {
    {
      const accepted = [];
      const rejected = [];
      for (const op of Array.isArray(ops) ? ops : []) {
        const err = validateOp(op);
        if (err) {
          rejected.push({ opId: op?.opId, error: err });
          continue;
        }
        // A resend of an op already applied (e.g. after a dropped connection) is a no-op.
        if (this.log.some((e) => e.op.opId === op.opId)) continue;
        const clean = { opId: op.opId, clientId: String(clientId || op.clientId || ""), kind: op.kind, entity: op.entity, id: op.id, ...(op.fields ? { fields: op.fields } : {}) };
        applyOp(this.state, clean);
        const entry = { seq: ++this.seq, op: clean };
        this.log.push(entry);
        accepted.push(entry);
      }
      if (this.log.length > LOG_MAX) this.log.splice(0, this.log.length - LOG_MAX);
      if (accepted.length) {
        await this.write();
        this.emit(accepted);
      }
      return { accepted, rejected, seq: this.seq };
    }
  }

  // Ops after `since`, or null if the log no longer goes back that far (reload instead).
  since(since) {
    if (since >= this.seq) return [];
    if (!this.log.length || this.log[0].seq > since + 1) return null;
    return this.log.filter((e) => e.seq > since);
  }

  // Older canvas tabs and tools still send the whole document; turn it into ops.
  putDocument(doc, clientId = "legacy") {
    return this.lock(async () => {
      const ops = diff(this.state, fromV2Over(this.state, doc), clientId);
      if (doc?.activePage) this.prefs.activePage = doc.activePage;
      for (const p of doc?.pages || []) if (p?.id && p.camera) this.prefs.cameras[p.id] = p.camera;
      if (ops.length) return this.apply(clientId, ops);
      await this.write();
      return { accepted: [], rejected: [], seq: this.seq };
    });
  }

  // Where this person last was (single user locally, so it lives with the project).
  setPrefs({ activePage, cameras, theme } = {}) {
    return this.lock(async () => {
      if (typeof activePage === "string") this.prefs.activePage = activePage;
      if (theme === "dark" || theme === "light") this.prefs.theme = theme;
      if (cameras && typeof cameras === "object") for (const [id, c] of Object.entries(cameras)) if (c && typeof c.z === "number") this.prefs.cameras[id] = c;
      await this.write();
    });
  }

  // Adds a page at the end (from the toolbar's page picker).
  addPage(name, id) {
    const pages = Object.values(this.state.pages).filter((p) => !p.deleted);
    const taken = new Set(pages.map((p) => p.name));
    let title = String(name || "").replace(/\s+/g, " ").trim().slice(0, 80);
    if (!title) {
      let n = pages.length + 1;
      while (taken.has(`Page ${n}`)) n++;
      title = `Page ${n}`;
    }
    const last = pages.map((p) => p.sortKey).sort().at(-1) || null;
    const op = { opId: newOpId("server"), clientId: "server", kind: "create", entity: "pages", id, fields: { name: title, sortKey: keyBetween(last, null) } };
    return this.submit("server", [op]).then(() => ({ id, name: title }));
  }

  document() {
    return toV2(this.state, this.prefs);
  }

  async write() {
    const tmp = `${this.file}.tmp-${process.pid}`;
    await fs.writeFile(tmp, JSON.stringify(this.document(), null, 1));
    await fs.rename(tmp, this.file);
  }

  onOps(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  emit(entries) {
    for (const fn of this.listeners) fn(entries);
  }
}
