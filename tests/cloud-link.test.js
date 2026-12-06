// A folder linked to a cloud project (relay link): its relay sends snapshots and new
// pages to the cloud, keeps them in the outbox while the cloud can't be reached, and
// sends the canvas link to the cloud project. The cloud here is a stand-in.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { startRelay } from "./helpers.js";

const PROJECT = "11111111-2222-3333-4444-555555555555";

async function fakeCloud() {
  const cloud = { objects: new Map(), snapshots: [], ops: [], down: false, calls: [] };
  const state = { version: 3, project: {}, pages: { p1: { id: "p1", name: "Page 1", sortKey: "a0" } }, placements: {}, snapshots: {}, annotations: {} };
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks);
    const u = new URL(req.url, "http://x");
    cloud.calls.push(`${req.method} ${u.pathname}`);
    const json = (status, v) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(v));
    if (u.pathname.startsWith("/upload/")) {
      cloud.objects.set(u.pathname.slice(8), raw);
      return json(200, {});
    }
    if (cloud.down) return json(503, { error: "down for maintenance" });
    if (req.headers.authorization !== "Bearer rly_t") return json(401, { error: "Sign in first" });
    const base = `/api/projects/${PROJECT}`;
    const body = raw.length ? JSON.parse(raw) : null;
    if (u.pathname === `${base}/state`) return json(200, { state, prefs: { activePage: null, cameras: {} }, seq: cloud.ops.length });
    if (u.pathname === `${base}/ops`) {
      for (const op of body.ops) {
        cloud.ops.push(op);
        if (op.entity === "pages") state.pages[op.id] = { id: op.id, ...op.fields };
      }
      return json(200, { accepted: body.ops.length, rejected: [] });
    }
    if (u.pathname === `${base}/snapshots/prepare`) {
      const uploads = {};
      for (const [k, ext] of [["html_sha", "html"], ["picture_sha", "webp"]])
        if (body[k] && !cloud.objects.has(body[k])) uploads[ext] = { signedUrl: `http://127.0.0.1:${server.address().port}/upload/${body[k]}` };
      return json(200, { uploads });
    }
    if (u.pathname === `${base}/snapshots` && req.method === "POST") {
      const html = cloud.objects.get(body.html_sha);
      if (!html || createHash("sha256").update(html).digest("hex") !== body.html_sha) return json(400, { error: "not uploaded" });
      cloud.snapshots.push({ ...body, html: html.toString() });
      return json(201, body.meta);
    }
    const patch = u.pathname.match(/\/snapshots\/([^/]+)$/);
    if (patch && req.method === "PATCH") {
      if (!cloud.objects.has(body.picture?.sha)) return json(400, { error: "no picture" });
      cloud.pictures = [...(cloud.pictures || []), patch[1]];
      return json(200, {});
    }
    json(404, { error: "Not found" });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  cloud.url = `http://127.0.0.1:${server.address().port}`;
  cloud.close = () => server.close();
  return cloud;
}

test("a linked folder snaps into the cloud project, and queues while it can't reach it", async () => {
  const cloud = await fakeCloud();
  const cfg = await fs.mkdtemp(path.join(os.tmpdir(), "relay-cfg-"));
  process.env.RELAY_CONFIG_DIR = cfg;
  const { setLink } = await import("../packages/server/src/cloud-link.js");
  await fs.writeFile(path.join(cfg, "auth.json"), JSON.stringify({ url: cloud.url, token: "rly_t", email: "a@example.com" }));
  const relay = await startRelay({ env: { RELAY_CONFIG_DIR: cfg } });
  try {
    // Not linked yet: the local canvas.
    assert.equal((await fetch(`${relay.base}/`, { redirect: "manual" })).status, 200);
    await setLink(relay.project, { url: cloud.url, projectId: PROJECT, name: "Checkout" });

    // The canvas link goes to the cloud project; the page picker shows its pages.
    const home = await fetch(`${relay.base}/`, { redirect: "manual" });
    assert.equal(home.status, 302);
    assert.equal(home.headers.get("location"), `${cloud.url}/p/${PROJECT}`);
    assert.deepEqual((await relay.api("GET", "/api/canvas")).json.pages, [{ id: "p1", name: "Page 1" }]);
    const page = (await relay.api("POST", "/api/pages", { name: "Flows" })).json;
    assert.equal(page.name, "Flows");
    assert.equal(cloud.ops.at(-1).entity, "pages");
    assert.match(cloud.ops.at(-1).clientId, /^cli-[0-9a-f]{8}$/);

    // A snap: uploaded (page bytes straight to storage), placed on the page it was sent to.
    const r = await relay.api("POST", "/api/snapshots", { html: "<h1>One</h1>", meta: { url: "http://localhost:3000/", label: "One", viewport: { w: 800, h: 600 }, page: page.id } });
    assert.equal(r.status, 201);
    assert.equal(r.json.cloud, `${cloud.url}/p/${PROJECT}`);
    assert.equal(cloud.snapshots.length, 1);
    assert.equal(cloud.snapshots[0].html, "<h1>One</h1>");
    assert.equal(cloud.snapshots[0].page, page.id);
    assert.equal(cloud.snapshots[0].id, r.json.id);
    assert.equal(cloud.snapshots[0].meta.label, "One");
    // Nothing kept locally once it's up.
    const outbox = path.join(relay.dir, "outbox");
    await waitFor(async () => (await fs.readdir(outbox).catch(() => [])).length === 0).catch(async (e) => {
      throw new Error(`${e.message}: ${await fs.readdir(outbox)}\n${relay.log()}`);
    });
    assert.deepEqual(await fs.readdir(path.join(relay.dir, "snaps")).catch(() => []), []);

    // The cloud is down: the snap waits in the outbox, and goes first once it's back.
    cloud.down = true;
    const queued = await relay.api("POST", "/api/snapshots", { html: "<h1>Two</h1>", meta: { label: "Two" } });
    assert.equal(queued.status, 202);
    assert.equal(queued.json.queued, true);
    assert.deepEqual((await fs.readdir(outbox)).sort(), [`${queued.json.id}.html`, `${queued.json.id}.json`]);
    cloud.down = false;
    const three = await relay.api("POST", "/api/snapshots", { html: "<h1>Three</h1>", meta: { label: "Three" } });
    assert.equal(three.status, 201);
    assert.deepEqual(cloud.snapshots.map((s) => s.meta.label), ["One", "Two", "Three"]);
    await waitFor(async () => (await fs.readdir(outbox)).length === 0);
  } finally {
    await relay.stop();
    cloud.close();
    await fs.rm(cfg, { recursive: true, force: true });
    delete process.env.RELAY_CONFIG_DIR;
  }
});

async function waitFor(check, ms = 5000) {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`timed out`);
    await new Promise((r) => setTimeout(r, 50));
  }
}
