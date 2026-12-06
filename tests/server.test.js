// The local server's API: what the toolbar, canvas and skills rely on today.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { startRelay } from "./helpers.js";

let r;
before(async () => (r = await startRelay()));
after(() => r.stop());

test("info reports the project", async () => {
  const { json } = await r.api("GET", "/api/info");
  assert.equal(json.root, r.project);
  assert.equal(json.port, r.port);
});

test("a new project gets an empty canvas", async () => {
  const { json } = await r.api("GET", "/api/canvas");
  assert.ok(json);
});

test("snapshot lifecycle: create, list, rename, delete to trash, restore", async () => {
  const s = await r.snap({ label: "First", page: "p1" });
  assert.match(s.id, /^[a-z0-9-]+$/);
  assert.equal(s.label, "First");
  assert.equal(s.page, "p1");

  const html = await fetch(`${r.base}/snaps/${s.id}.html`);
  assert.equal(html.status, 200);
  assert.match(html.headers.get("content-security-policy"), /script-src 'none'/);
  assert.match(await html.text(), /Hello/);

  let list = (await r.api("GET", "/api/snapshots")).json;
  assert.ok(list.some((m) => m.id === s.id));

  const renamed = await r.api("PATCH", `/api/snapshots/${s.id}`, { label: "  Renamed \n twice " });
  assert.equal(renamed.json.label, "Renamed twice");

  assert.equal((await r.api("DELETE", `/api/snapshots/${s.id}`, undefined, { "X-Relay-Why": "test" })).status, 200);
  list = (await r.api("GET", "/api/snapshots")).json;
  assert.ok(!list.some((m) => m.id === s.id));
  await fs.access(path.join(r.dir, "trash", `${s.id}.json`));
  assert.match(await fs.readFile(path.join(r.dir, "relay.log"), "utf8"), new RegExp(`trashed ${s.id}  \\(test\\)`));

  const back = await r.api("POST", `/api/snapshots/${s.id}/restore`);
  assert.equal(back.status, 200);
  assert.equal(back.json.label, "Renamed twice");
});

test("duplicate copies a snapshot under a new id, also from the trash", async () => {
  const s = await r.snap({ label: "Dup me", page: "p1" });
  const copy = (await r.api("POST", `/api/snapshots/${s.id}/duplicate`)).json;
  assert.notEqual(copy.id, s.id);
  assert.equal(copy.label, "Dup me");
  assert.equal(copy.page, undefined);
  await r.api("DELETE", `/api/snapshots/${s.id}`);
  const fromTrash = await r.api("POST", `/api/snapshots/${s.id}/duplicate`);
  assert.equal(fromTrash.status, 201);
});

test("bad ids are refused", async () => {
  assert.equal((await r.api("DELETE", "/api/snapshots/..%2Fx")).status, 400);
  assert.equal((await fetch(`${r.base}/snaps/BAD!.html`)).status, 400);
});

test("canvas PUT keeps pages it didn't know about and never revives deleted ones", async () => {
  const page = (id, name) => ({ id, name, camera: null, layout: {}, annotations: [] });
  await r.api("PUT", "/api/canvas", { version: 2, activePage: "p1", pages: [page("p1", "One"), page("p2", "Two")] });
  // Toolbar adds a page meanwhile.
  const added = (await r.api("POST", "/api/pages", { name: "From toolbar" })).json;
  // A tab that hadn't seen it saves, and deletes p2.
  await r.api("PUT", "/api/canvas", { version: 2, activePage: "p1", deletedPages: ["p2"], pages: [page("p1", "One")] });
  let doc = (await r.api("GET", "/api/canvas")).json;
  assert.deepEqual(doc.pages.map((p) => p.id).sort(), ["p1", added.id].sort());
  // A stale tab that still has p2 saves: p2 stays gone.
  await r.api("PUT", "/api/canvas", { version: 2, activePage: "p1", pages: [page("p1", "One"), page("p2", "Two"), page(added.id, "From toolbar")] });
  doc = (await r.api("GET", "/api/canvas")).json;
  assert.ok(!doc.pages.some((p) => p.id === "p2"));
  assert.ok(doc.deletedPages.includes("p2"));
});

test("pages get default names", async () => {
  const a = (await r.api("POST", "/api/pages", {})).json;
  assert.match(a.name, /^Page \d+$/);
});

test("events stream announces snapshots", async () => {
  const ctrl = new AbortController();
  const res = await fetch(`${r.base}/api/events`, { signal: ctrl.signal });
  const reader = res.body.getReader();
  const got = (async () => {
    let buf = "";
    for (;;) {
      const { value } = await reader.read();
      buf += new TextDecoder().decode(value);
      const m = buf.match(/event: snapshot\ndata: (.*)\n/);
      if (m) return JSON.parse(m[1]);
    }
  })();
  const s = await r.snap({ label: "Evented" });
  const ev = await got;
  ctrl.abort();
  assert.equal(ev.id, s.id);
});

test("ops: applied in order, announced, resends ignored, bad ones refused", async () => {
  const { json: s0 } = await r.api("GET", "/api/state");
  const op = { opId: "t:1", clientId: "t", kind: "create", entity: "pages", id: "pz", fields: { name: "Zed", sortKey: "z" } };
  const first = await r.api("POST", "/api/ops", { clientId: "t", ops: [op] });
  assert.equal(first.json.accepted.length, 1);
  assert.equal(first.json.accepted[0].seq, s0.seq + 1);
  const again = await r.api("POST", "/api/ops", { clientId: "t", ops: [op] });
  assert.equal(again.json.accepted.length, 0, "a resend is a no-op");
  const bad = await r.api("POST", "/api/ops", { clientId: "t", ops: [{ ...op, opId: "t:2", fields: { evil: 1 } }] });
  assert.equal(bad.status, 400);
  assert.match(bad.json.rejected[0].error, /unknown field/);
  const since = await r.api("GET", `/api/ops?since=${s0.seq}`);
  assert.deepEqual(since.json.entries.map((e) => e.op.opId), ["t:1"]);
  const doc = (await r.api("GET", "/api/canvas")).json;
  assert.ok(doc.pages.some((p) => p.id === "pz" && p.name === "Zed"), "canvas.json keeps the page-shaped format");
});

test("prefs are kept with the document", async () => {
  await r.api("PUT", "/api/prefs", { activePage: "p1", cameras: { p1: { x: 3, y: 4, z: 0.7 } } });
  const doc = (await r.api("GET", "/api/canvas")).json;
  assert.deepEqual(doc.pages.find((p) => p.id === "p1").camera, { x: 3, y: 4, z: 0.7 });
});

test("an image becomes a snapshot at its on-screen size", async () => {
  const { deflateSync, crc32 } = await import("node:zlib");
  // A 6×9 PNG, as a phone screenshot at 3× would be (2×3 points).
  const chunk = (type, data) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, "ascii");
    data.copy(out, 8);
    out.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, "ascii"), data])), 8 + data.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(6, 0);
  ihdr.writeUInt32BE(9, 4);
  ihdr[8] = 8; ihdr[9] = 2;
  const rows = Buffer.alloc(9 * (1 + 6 * 3), 0x80);
  for (let y = 0; y < 9; y++) rows[y * 19] = 0;
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);

  const { status, json } = await r.api("POST", "/api/snapshots", { image: png.toString("base64"), scale: 3, meta: { title: "Home", source: "iPhone 16 Pro · iOS Simulator", label: "Home screen" } });
  assert.equal(status, 201);
  assert.equal(json.kind, "image");
  assert.equal(json.source, "iPhone 16 Pro · iOS Simulator");
  assert.equal(json.label, "Home screen");
  assert.deepEqual(json.viewport, { w: 2, h: 3 });
  assert.equal(json.docHeight, 3);
  assert.deepEqual(json.image, { w: 6, h: 9, scale: 3, mime: "image/png" });
  const html = await (await fetch(`${r.base}/snaps/${json.id}.html`)).text();
  assert.match(html, /<img [^>]*src="data:image\/png;base64,/);
  assert.ok(html.includes(png.toString("base64")));

  const bad = await r.api("POST", "/api/snapshots", { image: Buffer.from("not an image at all, sorry").toString("base64"), meta: {} });
  assert.equal(bad.status, 400);

  // With the app's elements: a box per element, smallest on top, named for the canvas.
  const elements = {
    screen: { w: 2, h: 3 },
    tree: { type: "application", label: "Demo", frame: [0, 0, 2, 3], children: [
      { type: "other", frame: [0, 0, 2, 3], children: [
        { type: "button", label: "Sign in", frame: [0, 1, 2, 1], children: [{ type: "text", label: "Sign in", frame: [0.5, 1.2, 1, 0.5] }] },
        { type: "other", frame: [0, 0, 2, 3] }, // an unlabelled container adds nothing
        { type: "button", label: "Off screen", frame: [5, 5, 1, 1] },
      ] },
    ] },
  };
  const withEls = await r.api("POST", "/api/snapshots", { image: png.toString("base64"), scale: 3, elements, meta: { source: "iPhone 17 · iOS 27.2" } });
  assert.equal(withEls.status, 201);
  assert.equal(withEls.json.image.elements, 3);
  const page = await (await fetch(`${r.base}/snaps/${withEls.json.id}.html`)).text();
  const labels = [...page.matchAll(/data-label="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(labels, ["View · Demo", "Button · Sign in", "Text · Sign in"]);
  assert.match(page, /data-label="Button · Sign in"[^>]*style="left:0px;top:1px;width:2px;height:1px"/);
});
