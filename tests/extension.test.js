// The extension's background worker (apps/extension/src/background.js), run against a
// stand-in for Chrome's extension APIs.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import vm from "node:vm";
import { REPO } from "./helpers.js";

const CLOUD = "https://relay.example";

function area() {
  const data = new Map();
  return {
    data,
    async get(key) {
      return data.has(key) ? { [key]: structuredClone(data.get(key)) } : {};
    },
    async set(obj) {
      for (const [k, v] of Object.entries(obj)) data.set(k, structuredClone(v));
    },
    async remove(keys) {
      for (const k of [].concat(keys)) data.delete(k);
    },
  };
}
const event = () => {
  const fns = [];
  return { fns, addListener: (f) => fns.push(f) };
};

async function loadWorker() {
  const src = (await fs.readFile(path.join(REPO, "apps/extension/src/background.js"), "utf8")).replaceAll("__CLOUD__", CLOUD);
  const windows = []; // { id, incognito, type, url }
  const fetches = [];
  const chrome = {
    runtime: { id: "ext", getManifest: () => ({ version: "9.9.9" }), onMessage: event(), onMessageExternal: event(), onInstalled: event(), getURL: (p) => `chrome-extension://ext/${p}` },
    storage: { local: area(), session: area() },
    windows: {
      onRemoved: event(),
      async create(o) {
        const w = { id: windows.length + 100, incognito: !!o.incognito, type: o.type || "normal", url: o.url };
        windows.push(w);
        return w;
      },
      async getAll() {
        return windows.filter((w) => !w.closed);
      },
      async update() {},
      async remove(id) {
        const w = windows.find((x) => x.id === id);
        if (w) w.closed = true;
      },
    },
    tabs: { onUpdated: event(), onRemoved: event(), query: async () => [], create: async () => ({}), update: async () => ({}) },
    action: { onClicked: event() },
    scripting: { executeScript: async () => [] },
    extension: { isAllowedFileSchemeAccess: async () => true },
  };
  const fetch = async (url, init = {}) => {
    fetches.push({ url, method: init.method || "GET", auth: init.headers?.authorization });
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
  };
  vm.runInNewContext(src, { chrome, fetch, URL, URLSearchParams, Response, TextEncoder, crypto, console, setTimeout, clearTimeout, structuredClone, globalThis: {} });
  // Sends a message as the toolbar would, from a normal or an incognito tab.
  const send = (msg, incognito = false) =>
    new Promise((resolve) => chrome.runtime.onMessage.fns[0](msg, { id: "ext", tab: { id: 1, index: 0, windowId: 1, incognito } }, resolve));
  const external = (msg, incognito, windowId) =>
    new Promise((resolve) => chrome.runtime.onMessageExternal.fns[0](msg, { origin: CLOUD, tab: { incognito, windowId } }, resolve));
  const closeWindow = async (w) => {
    w.closed = true;
    for (const f of chrome.windows.onRemoved.fns) await f(w.id);
  };
  return { chrome, windows, fetches, send, external, closeWindow };
}

const conn = (token, name) => ({ token, expiresAt: new Date(Date.now() + 864e5).toISOString(), project: { id: name, name } });

test("extension: incognito tabs don't get the normal window's connection; they connect in incognito and it's forgotten when incognito closes", async () => {
  const w = await loadWorker();
  await w.chrome.storage.local.set({ connection: conn("rct_normal", "Normal project") });

  assert.equal((await w.send({ type: "connection" })).project.name, "Normal project");
  assert.equal(await w.send({ type: "connection" }, true), null);
  assert.equal((await w.send({ type: "api", path: "" }, true)).status, 401); // nothing sent with the normal token
  assert.equal(w.fetches.length, 0);

  // Connecting from incognito opens the Connect window in incognito, and keeps the
  // token in memory only.
  const connecting = w.send({ type: "connect" }, true);
  await new Promise((r) => setTimeout(r, 0));
  const popup = w.windows.at(-1);
  assert.equal(popup.incognito, true);
  assert.match(popup.url, /\/capture\/connect\?/);
  await w.external({ type: "relay:connected", connection: conn("rct_incognito", "Incognito project") }, true, popup.id);
  assert.equal((await connecting).connection.project.name, "Incognito project");
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(popup.closed, true); // the extension closes the Connect window once it's done
  assert.equal(w.chrome.storage.session.data.get("connection").token, "rct_incognito");
  assert.equal(w.chrome.storage.local.data.get("connection").token, "rct_normal"); // untouched

  await w.send({ type: "api", path: "" }, true);
  assert.equal(w.fetches.at(-1).auth, "Bearer rct_incognito");
  await w.send({ type: "api", path: "" });
  assert.equal(w.fetches.at(-1).auth, "Bearer rct_normal");

  // Sites agreed to in incognito aren't written to disk.
  await w.send({ type: "site", origin: "https://shop.example", allow: true, keepTyped: true }, true);
  assert.ok(w.chrome.storage.session.data.get("sites")["https://shop.example"]);
  assert.equal(w.chrome.storage.local.data.get("sites"), undefined);

  // Closing the last incognito window revokes and forgets its connection.
  const incWin = await w.chrome.windows.create({ incognito: true });
  const other = await w.chrome.windows.create({ incognito: true });
  await w.closeWindow(other);
  assert.ok(w.chrome.storage.session.data.get("connection")); // still an incognito window open
  await w.closeWindow(incWin);
  assert.equal(w.chrome.storage.session.data.get("connection"), undefined);
  assert.equal(w.chrome.storage.session.data.get("sites"), undefined);
  assert.ok(w.fetches.some((f) => f.method === "DELETE" && f.auth === "Bearer rct_incognito"));
  assert.equal((await w.send({ type: "connection" })).project.name, "Normal project");
});
