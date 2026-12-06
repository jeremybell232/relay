// The canvas in a real (headless) Chrome: the behaviour the store/ops refactor must keep.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { startRelay, launchChrome, chromePath } from "./helpers.js";

const skip = !chromePath && "no Chrome installed";
let r, chrome, page;

before(async () => {
  if (skip) return;
  r = await startRelay();
  chrome = await launchChrome();
});
after(async () => {
  await chrome?.close();
  await r?.stop();
});

const cards = () => page.eval(() => [...document.querySelectorAll("#cards .card:not(.leaving)")].map((c) => c.dataset.id));
const serverIds = async () => (await r.api("GET", "/api/snapshots")).json.map((m) => m.id);
const savedDoc = async () => (await r.api("GET", "/api/canvas")).json;
const settle = (ms = 700) => new Promise((res) => setTimeout(res, ms)); // canvas saves after 500 ms

async function fresh() {
  // Each test starts from a clean project state on the same server.
  for (const id of await serverIds()) await r.api("DELETE", `/api/snapshots/${id}`, undefined, { "X-Relay-Why": "test reset" });
  // Saves keep pages they don't mention, so retire the old ones explicitly.
  const old = (await savedDoc()).pages?.map((p) => p.id).filter((id) => id !== "p1") || [];
  await r.api("PUT", "/api/canvas", { version: 2, activePage: "p1", deletedPages: old, pages: [{ id: "p1", name: "Page 1", camera: null, layout: {}, annotations: [] }] });
  if (page) await page.close();
  page = await chrome.newPage(r.base + "/");
  await page.waitFor(() => document.querySelector("#pages .row.page"));
}
async function selectFrame(id) {
  await page.eval((id) => document.querySelector(`#frames [data-snap="${id}"] .name`).click(), id);
  await page.waitFor((id) => document.querySelector(`#frames [data-snap="${id}"]`)?.getAttribute("aria-selected") === "true", { args: [id] });
}

test("loads without errors and shows snapshots", { skip }, async () => {
  await fresh();
  const a = await r.snap({ label: "Alpha", page: "p1" });
  await page.waitFor((id) => document.querySelector(`#cards .card[data-id="${id}"]`), { args: [a.id] });
  assert.deepEqual(await cards(), [a.id]);
  const names = await page.eval(() => [...document.querySelectorAll(".row.frame .name")].map((n) => n.textContent));
  assert.ok(names.includes("Alpha"));
  await settle();
  assert.ok((await savedDoc()).pages[0].layout[a.id], "auto-placed position is saved");
  assert.deepEqual(page.errors, []);
});

test("duplicate, undo and redo", { skip }, async () => {
  await fresh();
  const a = await r.snap({ label: "Dup", page: "p1" });
  await page.waitFor((id) => document.querySelector(`#cards .card[data-id="${id}"]`), { args: [a.id] });
  await selectFrame(a.id);
  await page.key("d", { meta: true });
  await page.waitFor(() => document.querySelectorAll("#cards .card:not(.leaving)").length === 2);
  assert.equal((await serverIds()).length, 2);
  await page.key("z", { meta: true });
  await page.waitFor(() => document.querySelectorAll("#cards .card:not(.leaving)").length === 1);
  await settle();
  assert.deepEqual(await serverIds(), [a.id]);
  await page.key("z", { meta: true, shift: true });
  await page.waitFor(() => document.querySelectorAll("#cards .card:not(.leaving)").length === 2);
  assert.deepEqual(page.errors, []);
});

test("delete and undo brings the snapshot back in place", { skip }, async () => {
  await fresh();
  const a = await r.snap({ label: "Gone", page: "p1" });
  await page.waitFor((id) => document.querySelector(`#cards .card[data-id="${id}"]`), { args: [a.id] });
  await settle();
  const at = (await savedDoc()).pages[0].layout[a.id];
  await selectFrame(a.id);
  await page.key("Backspace");
  await page.waitFor(() => !document.querySelector("#cards .card:not(.leaving)"));
  await settle();
  assert.deepEqual(await serverIds(), []);
  await page.key("z", { meta: true });
  await page.waitFor((id) => document.querySelector(`#cards .card[data-id="${id}"]:not(.leaving)`), { args: [a.id] });
  await settle();
  assert.deepEqual(await serverIds(), [a.id]);
  assert.deepEqual((await savedDoc()).pages[0].layout[a.id], at);
});

test("copy and paste makes a new snapshot", { skip }, async () => {
  await fresh();
  const a = await r.snap({ label: "Copy me", page: "p1" });
  await page.waitFor((id) => document.querySelector(`#cards .card[data-id="${id}"]`), { args: [a.id] });
  await selectFrame(a.id);
  await page.key("c", { meta: true });
  await page.key("v", { meta: true });
  await page.waitFor(() => document.querySelectorAll("#cards .card:not(.leaving)").length === 2);
  await settle(1800); // past the window where a paste could be undone by mistake
  assert.equal((await serverIds()).length, 2);
});

test("pages: add from the sidebar, and from the toolbar while open", { skip }, async () => {
  await fresh();
  await page.eval(() => document.querySelector("#add-page").click());
  await page.waitFor(() => document.querySelectorAll("#pages .row.page").length === 2);
  // Finish the inline rename if one opened.
  await page.eval(() => document.activeElement?.blur?.());
  await settle();
  assert.equal((await savedDoc()).pages.length, 2);
  await r.api("POST", "/api/pages", { name: "Toolbar page" });
  await page.waitFor(() => [...document.querySelectorAll("#pages .row.page .name")].some((n) => n.textContent === "Toolbar page"));
});

test("two tabs stay in sync", { skip }, async () => {
  await fresh();
  const other = await chrome.newPage(r.base + "/");
  await other.waitFor(() => document.querySelector("#pages .row.page"));
  await page.eval(() => document.querySelector("#add-page").click());
  await page.eval(() => document.activeElement?.blur?.());
  await other.waitFor(() => document.querySelectorAll("#pages .row.page").length === 2, { timeout: 4000 });
  await other.close();
});
