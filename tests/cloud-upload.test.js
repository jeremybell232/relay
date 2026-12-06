// relay upload: a folder's local project copied into a cloud project (a stand-in here).
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

const BIN = fileURLToPath(new URL("../bin/relay.js", import.meta.url));
const PROJECT = "11111111-2222-3333-4444-555555555555";
const sha = (b) => createHash("sha256").update(b).digest("hex");

async function fakeCloud() {
  const cloud = { objects: new Map(), imports: [] };
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks);
    const u = new URL(req.url, "http://x");
    const json = (status, v) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(v));
    if (u.pathname.startsWith("/upload/")) {
      cloud.objects.set(u.pathname.slice(8), raw);
      return json(200, {});
    }
    if (req.headers.authorization !== "Bearer rly_t") return json(401, { error: "Sign in first" });
    const body = raw.length ? JSON.parse(raw) : null;
    const base = `/api/projects/${PROJECT}`;
    if (u.pathname === "/api/me") return json(200, { email: "a@example.com", teams: [{ id: "o", name: "Design", role: "editor", projects: [{ id: PROJECT, name: "Checkout" }] }] });
    if (u.pathname === `${base}/state`)
      return json(200, { state: { version: 3, project: {}, pages: { p1: { id: "p1", name: "Page 1", sortKey: "a0" } }, placements: {}, snapshots: {}, annotations: {} }, prefs: {} });
    if (u.pathname === `${base}/snapshots/prepare`) {
      const uploads = {};
      for (const [k, ext] of [["html_sha", "html"], ["picture_sha", "webp"]])
        if (body[k] && !cloud.objects.has(body[k])) uploads[ext] = { signedUrl: `http://127.0.0.1:${server.address().port}/upload/${body[k]}` };
      return json(200, { uploads });
    }
    if (u.pathname === `${base}/import`) {
      for (const s of body.snapshots) if (!cloud.objects.has(s.html_sha)) return json(400, { error: "not uploaded" });
      cloud.imports.push(body);
      return json(200, { snapshots: body.snapshots.length, ops: Object.keys(body.state.pages).length });
    }
    json(404, { error: "Not found" });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  cloud.url = `http://127.0.0.1:${server.address().port}`;
  cloud.close = () => server.close();
  return cloud;
}

const run = (args, env) =>
  new Promise((resolve) => {
    const p = spawn(process.execPath, [BIN, ...args], { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (out += d));
    p.on("close", (code) => resolve({ code, out }));
  });

test("relay upload copies snapshots, pictures, pages and notes, and can run again", async () => {
  const cloud = await fakeCloud();
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "relay-up-"));
  const cfg = path.join(tmp, "cfg");
  const proj = path.join(tmp, "shop");
  const snaps = path.join(proj, "shop.relay", "snaps");
  await fs.mkdir(cfg);
  await fs.mkdir(snaps, { recursive: true });
  await fs.writeFile(path.join(cfg, "auth.json"), JSON.stringify({ url: cloud.url, token: "rly_t" }));
  for (const [id, label] of [["aaa-1", "Cart"], ["bbb-2", "Checkout"]]) {
    await fs.writeFile(path.join(snaps, `${id}.html`), `<h1>${label}</h1>`);
    await fs.writeFile(path.join(snaps, `${id}.json`), JSON.stringify({ id, url: "http://localhost:3000/cart", title: label, label, viewport: { w: 800, h: 600 }, page: "p1" }));
  }
  await fs.writeFile(path.join(snaps, "aaa-1.webp"), "picture bytes");
  await fs.writeFile(
    path.join(proj, "shop.relay", "canvas.json"),
    JSON.stringify({
      version: 2,
      activePage: "p1",
      pages: [
        { id: "p1", name: "Page 1", layout: { "aaa-1": { x: 0, y: 0 }, "bbb-2": { x: 900, y: 0 }, "gone-3": { x: 1, y: 1 } }, annotations: [{ id: "n1", type: "note", text: "Bigger button", at: { snap: "aaa-1", path: [], dx: 1, dy: 2 } }] },
        { id: "p2", name: "Mobile", layout: {}, annotations: [] },
      ],
    }),
  );
  const env = { RELAY_CONFIG_DIR: cfg };
  try {
    // Without --yes and without a terminal, it asks for --yes instead of uploading.
    const refused = await run(["upload", "--dir", proj, "--project", "Checkout"], env);
    assert.equal(refused.code, 1);
    assert.match(refused.out, /2 snapshots .*, 2 pages, 1 note/);
    assert.match(refused.out, /captured from: http:\/\/localhost:3000 \(2\)/);
    assert.match(refused.out, /--yes/);
    assert.equal(cloud.imports.length, 0);

    const r = await run(["upload", "--dir", proj, "--project", "Checkout", "--yes"], env);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /Uploaded 2 snapshots to "Checkout"/);
    // Files went straight to storage, by hash.
    assert.ok(cloud.objects.has(sha("<h1>Cart</h1>")));
    assert.ok(cloud.objects.has(sha("picture bytes")));
    // First the layout: pages get their own ids (not the cloud's "p1"), names that
    // don't clash, and only placements for snapshots that exist.
    const [layout, snapshots] = cloud.imports;
    const pages = Object.values(layout.state.pages);
    assert.deepEqual(pages.map((p) => p.name).sort(), ["Mobile", "Page 1 (shop)"]);
    assert.ok(pages.every((p) => /^p[0-9a-f]{10}$/.test(p.id)));
    const page1 = pages.find((p) => p.name === "Page 1 (shop)").id;
    assert.deepEqual(Object.keys(layout.state.placements).sort(), ["aaa-1", "bbb-2"]);
    assert.equal(layout.state.placements["aaa-1"].pageId, page1);
    assert.equal(layout.state.annotations.n1.pageId, page1);
    assert.equal(layout.state.annotations.n1.text, "Bigger button");
    // Then the snapshots, with their pictures.
    assert.deepEqual(snapshots.snapshots.map((s) => [s.id, s.label, !!s.picture_sha]), [["aaa-1", "Cart", true], ["bbb-2", "Checkout", false]]);
    assert.equal(snapshots.snapshots[0].meta.page, undefined);

    // It records the move and links the folder.
    const moved = JSON.parse(await fs.readFile(path.join(proj, "shop.relay", "MOVED.json"), "utf8"));
    assert.equal(moved.to, `${cloud.url}/p/${PROJECT}`);
    const links = JSON.parse(await fs.readFile(path.join(cfg, "projects.json"), "utf8"));
    assert.equal(links[proj].projectId, PROJECT);
    // The local copy is untouched.
    assert.equal((await fs.readdir(snaps)).length, 5);

    // Again (linked now, so no --project): the same page ids, so nothing doubles up.
    const again = await run(["upload", "--dir", proj, "--yes"], env);
    assert.equal(again.code, 0, again.out);
    assert.deepEqual(Object.keys(cloud.imports[2].state.pages).sort(), Object.keys(layout.state.pages).sort());
  } finally {
    cloud.close();
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
