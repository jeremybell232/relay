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
// Waits past the canvas's save delay (300 ms), then until everything it had to save
// has reached the server. A fixed sleep alone failed now and then on a busy machine.
const settle = async (ms = 400) => {
  await new Promise((res) => setTimeout(res, ms));
  await page.waitFor(() => window.relayCanvasIdle?.());
};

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

// Drops (or pastes) made-up image files, the way the browser hands them over.
const giveFiles = (how, files, at = { x: 700, y: 400 }) =>
  page.eval(async (how, files, at) => {
    const data = new DataTransfer();
    for (const f of files) {
      const c = Object.assign(document.createElement("canvas"), { width: f.w, height: f.h });
      c.getContext("2d").fillRect(0, 0, f.w, f.h);
      const blob = f.text ? new Blob([f.text]) : await new Promise((r) => c.toBlob(r, "image/png"));
      data.items.add(new File([blob], f.name, { type: f.type || "image/png" }));
    }
    const el = how === "paste" ? document.body : document.querySelector("#viewport");
    el.dispatchEvent(how === "paste" ? new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }) : new DragEvent("drop", { dataTransfer: data, clientX: at.x, clientY: at.y, bubbles: true, cancelable: true }));
  }, how, files, at);

test("images: drop several, undo and redo them together", { skip }, async () => {
  await fresh();
  await giveFiles("drop", [{ name: "One.png", w: 300, h: 200 }, { name: "Two@2x.png", w: 400, h: 200 }, { name: "notes.txt", type: "text/plain", text: "hi" }]);
  await page.waitFor(() => document.querySelectorAll("#cards .card").length === 2);
  await settle();
  const metas = (await r.api("GET", "/api/snapshots")).json;
  assert.deepEqual(metas.map((m) => [m.title, m.kind, m.viewport.w, m.viewport.h]).sort(), [["One", "image", 300, 200], ["Two", "image", 200, 100]]);
  const { layout } = (await savedDoc()).pages[0];
  const [one, two] = ["One", "Two"].map((t) => layout[metas.find((m) => m.title === t).id]);
  assert.equal(two.x - one.x, 380); // side by side
  assert.equal(two.y, one.y);
  await page.waitFor(() => !document.querySelector(".adding"));
  await page.key("z", { meta: true });
  await page.waitFor(() => !document.querySelector("#cards .card"));
  await settle();
  assert.deepEqual(await serverIds(), []);
  await page.key("z", { meta: true, shift: true });
  await page.waitFor(() => document.querySelectorAll("#cards .card").length === 2);
  await settle();
  assert.deepEqual((await savedDoc()).pages[0].layout, layout);
  assert.deepEqual(page.errors, []);
});

test("images: paste one; SVGs are drawn, broken files refused", { skip }, async () => {
  await fresh();
  await giveFiles("paste", [{ name: "image.png", w: 120, h: 80 }]);
  await page.waitFor(() => document.querySelectorAll("#cards .card").length === 1);
  await giveFiles("paste", [{ name: "logo.svg", type: "image/svg+xml", text: '<svg xmlns="http://www.w3.org/2000/svg" width="50" height="40"><script>1</script><rect width="50" height="40"/></svg>' }]);
  await page.waitFor(() => document.querySelectorAll("#cards .card").length === 2);
  await giveFiles("paste", [{ name: "bad.png", text: "not an image" }]);
  await page.waitFor(() => /Couldn't add that image/.test(document.querySelector("#toast").textContent));
  await settle();
  const metas = (await r.api("GET", "/api/snapshots")).json;
  assert.deepEqual(metas.map((m) => [m.title, m.viewport.w, m.image.mime]).sort(), [["Pasted image", 120, "image/png"], ["logo", 50, "image/png"]]);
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

const cardBox = (id) => page.eval((id) => {
  const r = document.querySelector(`#cards .card[data-id="${id}"] .frame`).getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + Math.min(r.height / 2, 200) };
}, id);

test("moving a frame, then undo, keeps another tab's change made meanwhile", { skip }, async () => {
  await fresh();
  const a = await r.snap({ label: "Mover", page: "p1" });
  await page.waitFor((id) => document.querySelector(`#cards .card[data-id="${id}"]`), { args: [a.id] });
  await settle();
  const before = (await savedDoc()).pages[0].layout[a.id];
  const from = await cardBox(a.id);
  await page.drag(from, { x: from.x + 120, y: from.y + 60 });
  await settle();
  const moved = (await savedDoc()).pages[0].layout[a.id];
  assert.notDeepEqual(moved, before, "the move is saved");

  // Meanwhile, in another tab, the page is renamed.
  const other = await chrome.newPage(r.base + "/");
  await other.waitFor(() => document.querySelector("#pages .row.page"));
  await other.eval(() => document.querySelector("#pages .row.page .name").dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
  await other.waitFor(() => document.querySelector("#pages input"));
  await other.eval(() => {
    const i = document.querySelector("#pages input");
    i.value = "Renamed elsewhere";
    i.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  await page.waitFor(() => [...document.querySelectorAll("#pages .row.page .name")].some((n) => n.textContent === "Renamed elsewhere"));

  await page.key("z", { meta: true });
  await settle();
  const doc = await savedDoc();
  assert.deepEqual(doc.pages[0].layout[a.id], before, "the move is undone");
  assert.equal(doc.pages[0].name, "Renamed elsewhere", "the other tab's rename stays");
  await other.close();
  assert.deepEqual(page.errors, []);
});

test("⌥-drag (Alt-drag) leaves the frame in place and drops a copy; undo removes it", { skip }, async () => {
  await fresh();
  const a = await r.snap({ label: "Altdrag", page: "p1" });
  await page.waitFor((id) => document.querySelector(`#cards .card[data-id="${id}"]`), { args: [a.id] });
  await settle();
  const before = (await savedDoc()).pages[0].layout[a.id];
  const from = await cardBox(a.id);
  // Mid-drag: a stand-in stays behind while ⌥ is held, and goes when it's let go.
  const ghosts = () => page.eval(() => document.querySelectorAll("#cards .dup-ghost").length);
  await page.mouse("mouseMoved", from.x, from.y, { buttons: 0, modifiers: 1 });
  await page.mouse("mousePressed", from.x, from.y, { modifiers: 1 });
  await page.mouse("mouseMoved", from.x + 30, from.y + 10, { modifiers: 1 });
  assert.equal(await ghosts(), 1);
  await page.mouse("mouseMoved", from.x + 40, from.y + 10, { modifiers: 0 });
  assert.equal(await ghosts(), 0);
  await page.mouse("mouseMoved", from.x + 30, from.y + 10, { modifiers: 1 });
  await page.mouse("mouseReleased", from.x + 30, from.y + 10, { modifiers: 0 });
  await page.waitFor(() => document.querySelectorAll("#cards .card:not(.leaving):not(.dup-ghost)").length === 2);
  await page.key("z", { meta: true });
  await page.waitFor(() => document.querySelectorAll("#cards .card:not(.leaving)").length === 1);
  await settle();
  // A whole ⌥-drag.
  await page.drag(from, { x: from.x + 150, y: from.y + 40 }, 8, 1);
  await page.waitFor(() => document.querySelectorAll("#cards .card:not(.leaving):not(.dup-ghost)").length === 2);
  await settle();
  const doc = (await savedDoc()).pages[0].layout;
  assert.deepEqual(doc[a.id], before, "the original stays where it was");
  const copy = (await serverIds()).find((id) => id !== a.id);
  assert.ok(copy && doc[copy], "the copy is placed");
  const [o, c] = [await cardBox(a.id), await cardBox(copy)];
  assert.ok(Math.abs(c.x - o.x - 150) < 3 && Math.abs(c.y - o.y - 40) < 3, `the copy is where it was dropped (${c.x - o.x}, ${c.y - o.y})`);
  assert.equal(await page.eval(() => document.querySelectorAll(".dup-ghost").length), 0, "no stand-ins left over");
  await page.key("z", { meta: true });
  await page.waitFor(() => document.querySelectorAll("#cards .card:not(.leaving)").length === 1);
  await settle();
  assert.deepEqual(await serverIds(), [a.id]);
  assert.deepEqual(page.errors, []);
});

test("a move in one tab shows in the other", { skip }, async () => {
  await fresh();
  const a = await r.snap({ label: "Shared", page: "p1" });
  await page.waitFor((id) => document.querySelector(`#cards .card[data-id="${id}"]`), { args: [a.id] });
  const other = await chrome.newPage(r.base + "/");
  await other.front(); // background tabs barely render (animation frames are throttled)
  await other.waitFor((id) => document.querySelector(`#cards .card[data-id="${id}"]`), { args: [a.id] });
  const pos = () => (id) => document.querySelector(`#cards .card[data-id="${id}"]`).style.transform || document.querySelector(`#cards .card[data-id="${id}"]`).style.left;
  const was = await other.eval(pos(), a.id);
  const from = await cardBox(a.id);
  await page.drag(from, { x: from.x + 200, y: from.y });
  await other.front();
  await other.waitFor((id, was) => {
    const c = document.querySelector(`#cards .card[data-id="${id}"]`);
    return (c.style.transform || c.style.left) !== was;
  }, { args: [a.id, was], timeout: 3000 });
  await other.close();
});

test("deleting a page, then undo, brings back the page and its frames", { skip }, async () => {
  await fresh();
  const added = (await r.api("POST", "/api/pages", { name: "Doomed" })).json;
  const a = await r.snap({ label: "On doomed", page: added.id });
  await page.waitFor((name) => [...document.querySelectorAll("#pages .row.page .name")].some((n) => n.textContent === name), { args: ["Doomed"] });
  await settle();
  assert.ok((await savedDoc()).pages.find((p) => p.id === added.id).layout[a.id]);
  await page.eval((id) => {
    const row = document.querySelector(`#pages [data-page="${id}"]`);
    row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 50, clientY: 100 }));
  }, added.id);
  await page.waitFor(() => !document.querySelector("#menu").hidden);
  await page.eval(() => document.querySelector('#menu [data-action="delete"]').click());
  await page.waitFor(() => document.querySelectorAll("#pages .row.page").length === 1);
  await settle();
  assert.ok(!(await savedDoc()).pages.some((p) => p.id === added.id));
  assert.deepEqual(await serverIds(), []);
  await page.key("z", { meta: true });
  await page.waitFor(() => document.querySelectorAll("#pages .row.page").length === 2);
  await settle(1000);
  const doc = await savedDoc();
  assert.ok(doc.pages.find((p) => p.id === added.id)?.layout[a.id], "page and its frame are back");
  assert.deepEqual(await serverIds(), [a.id]);
  assert.deepEqual(page.errors, []);
});

test("notes: add one, undo removes it, redo brings it back", { skip }, async () => {
  await fresh();
  const a = await r.snap({ label: "Annotated", page: "p1" }, "<!doctype html><html><body><h1 style='margin:40px'>Title</h1><p>Body</p></body></html>");
  await page.waitFor((id) => document.querySelector(`#cards .card[data-id="${id}"]`), { args: [a.id] });
  await page.key("y"); // Annotate tool
  const at = await page.eval((id) => {
    const r = document.querySelector(`#cards .card[data-id="${id}"] .frame`).getBoundingClientRect();
    return { x: r.x + 100, y: r.y + 60 }; // on the heading
  }, a.id);
  await page.mouse("mouseMoved", at.x, at.y, { buttons: 0 });
  await settle(300); // the pointer finds the element under it
  await page.mouse("mousePressed", at.x, at.y);
  await page.mouse("mouseReleased", at.x, at.y);
  await page.waitFor(() => document.querySelector("#notes [contenteditable=true]"));
  await page.eval(() => {
    const el = document.querySelector("#notes [contenteditable=true]");
    el.textContent = "Fix this";
    el.dispatchEvent(new InputEvent("input", { bubbles: true }));
    el.blur();
  });
  await settle();
  const notes = () => savedDoc().then((d) => d.pages[0].annotations.filter((x) => x.type === "note").map((x) => x.text));
  assert.deepEqual(await notes(), ["Fix this"]);
  // Still annotating: the next click pins another note.
  assert.equal(await page.eval(() => document.querySelector("[data-tool][aria-pressed=true]")?.dataset.tool), "note");
  await page.key("z", { meta: true });
  await settle();
  assert.deepEqual(await notes(), []);
  await page.key("z", { meta: true, shift: true });
  await settle();
  assert.deepEqual(await notes(), ["Fix this"]);
});

test("a note being written isn't deleted by another open canvas", { skip }, async () => {
  await fresh();
  const a = await r.snap({ label: "Shared", page: "p1" });
  await page.waitFor((id) => document.querySelector(`#cards .card[data-id="${id}"]`), { args: [a.id] });
  await settle();
  const other = await chrome.newPage(r.base + "/");
  await other.waitFor((id) => document.querySelector(`#cards .card[data-id="${id}"]`), { args: [a.id] });
  const saved = async () => (await savedDoc()).pages[0].annotations.map((x) => x.text);

  // Someone with an older canvas sends the note while it's still empty, then its text.
  const op = (kind, fields, n) => r.api("POST", "/api/ops", { clientId: "old", ops: [{ opId: `old:${n}`, clientId: "old", kind, entity: "annotations", id: "oldnote", fields }] });
  await op("create", { type: "note", at: { x: 0, y: 0 }, text: "", pageId: "p1" }, 1);
  await new Promise((res) => setTimeout(res, 800));
  await op("patch", { text: "From an older tab" }, 2);
  await page.waitFor(() => [...document.querySelectorAll("#notes .note")].some((n) => n.textContent === "From an older tab"));
  assert.deepEqual(await saved(), ["From an older tab"]);

  // Written here, slowly, with the other canvas open.
  await page.key("y");
  const at = await page.eval((id) => {
    const b = document.querySelector(`.card[data-id="${id}"] header .label`).getBoundingClientRect();
    return { x: b.x + 4, y: b.y + 6 };
  }, a.id);
  await page.mouse("mouseMoved", at.x, at.y, { buttons: 0 });
  await page.mouse("mousePressed", at.x, at.y);
  await page.mouse("mouseReleased", at.x, at.y);
  await page.waitFor(() => document.querySelector("#notes [contenteditable=true]"));
  await new Promise((res) => setTimeout(res, 900)); // long enough to save and come back
  assert.deepEqual(await saved(), ["From an older tab"], "an empty note isn't sent");
  await page.eval(() => {
    const el = document.querySelector("#notes [contenteditable=true]");
    el.textContent = "Written slowly";
    el.blur();
  });
  await settle();
  await other.waitFor(() => [...document.querySelectorAll("#notes .note")].some((n) => n.textContent === "Written slowly"));
  await new Promise((res) => setTimeout(res, 800));
  assert.deepEqual((await saved()).sort(), ["From an older tab", "Written slowly"]);
  // Still one undo step.
  await page.key("z", { meta: true });
  await settle();
  assert.deepEqual(await saved(), ["From an older tab"]);
  await other.close();
});

test("annotate a whole frame by its name, and an image where you click", { skip }, async () => {
  await fresh();
  const a = await r.snap({ label: "Whole", page: "p1" });
  await page.waitFor((id) => document.querySelector(`#cards .card[data-id="${id}"]`), { args: [a.id] });
  const annotate = async (sel, dx, dy, text) => {
    await page.key("y");
    const at = await page.eval((sel, dx, dy) => {
      const b = document.querySelector(sel).getBoundingClientRect();
      return { x: b.x + dx, y: b.y + dy };
    }, sel, dx, dy);
    await page.mouse("mouseMoved", at.x, at.y, { buttons: 0 });
    await page.mouse("mousePressed", at.x, at.y);
    await page.mouse("mouseReleased", at.x, at.y);
    await page.waitFor(() => document.querySelector("#notes [contenteditable=true]"));
    await page.eval((text) => {
      const el = document.querySelector("#notes [contenteditable=true]");
      el.textContent = text;
      el.dispatchEvent(new InputEvent("input", { bubbles: true }));
      el.blur();
    }, text);
    await settle();
    await page.key("Escape");
    return (await savedDoc()).pages[0].annotations.find((x) => x.text === text).at;
  };
  const whole = await annotate(`.card[data-id="${a.id}"] header .label`, 4, 6, "On the frame");
  assert.deepEqual([whole.snap, whole.path, whole.whole], [a.id, [], true]);
  // Drawn at the middle of the frame's left side, its card centred on that.
  const drawn = await page.eval((id) => {
    const box = (el) => el.getBoundingClientRect();
    const f = box(document.querySelector(`.card[data-id="${id}"] .frame`));
    const pin = box(document.querySelector("#handles .pin-hit, #shapes .pin-hit, #ink .pin-hit"));
    const note = box(document.querySelector("#notes .note"));
    return { dx: pin.x + pin.width / 2 - f.x, dy: pin.y + pin.height / 2 - (f.y + f.height / 2), card: note.y + note.height / 2 - (f.y + f.height / 2), left: note.right < f.x };
  }, a.id);
  assert.ok(Math.abs(drawn.dx) < 1 && Math.abs(drawn.dy) < 1 && Math.abs(drawn.card) < 1 && drawn.left, JSON.stringify(drawn));

  await giveFiles("paste", [{ name: "Photo.png", w: 400, h: 300 }]);
  await page.waitFor(() => document.querySelectorAll("#cards .card").length === 2 && !document.querySelector(".adding"));
  await settle();
  const img = (await r.api("GET", "/api/snapshots")).json.find((m) => m.kind === "image").id;
  await page.key("f"); // fit it on screen
  await settle(600);
  const on = await annotate(`.card[data-id="${img}"] .frame`, 60, 40, "On the image");
  assert.deepEqual([on.snap, on.path, on.label], [img, [], "Image"]);
  assert.ok(on.rel.x > 0 && on.rel.x < 200 && on.rel.y > 0 && on.rel.y < 150);
  assert.deepEqual(page.errors, []);
});

test("the exported canvas.html opens view-only from disk", { skip }, async () => {
  await fresh();
  const a = await r.snap({ label: "Exported", page: "p1" });
  await page.waitFor((id) => document.querySelector(`#cards .card[data-id="${id}"]`), { args: [a.id] });
  await settle(1500); // canvas.html is rewritten shortly after changes
  const file = await chrome.newPage();
  // Don't let it hop to the live canvas: that's the point of opening it from disk here.
  await r.api("GET", "/api/info");
  await file.goto(`file://${r.dir}/canvas.html`);
  await file.waitFor(() => document.body.classList.contains("is-view-only") || location.protocol === "http:", { timeout: 5000 });
  if ((await file.eval(() => location.protocol)) === "file:") {
    await file.waitFor((id) => document.querySelector(`#cards .card[data-id="${id}"]`), { args: [a.id] });
  }
  assert.deepEqual(file.errors, []);
  await file.close();
});

// A store that keeps everything in the page: what the web app and desktop app do with
// their own stores. `extra` adds properties to it.
const memoryStore = (extra = "") => `
    (() => {
      const listeners = [];
      let seq = 0;
      const log = [];
      const html = "<!doctype html><html><body><h1>From memory</h1></body></html>";
      const meta = { id: "mem1", url: "http://example.test/", title: "Memory", label: "In memory", viewport: { w: 800, h: 600 }, docHeight: 600, createdAt: new Date(0).toISOString() };
      const state = { version: 3, project: {}, pages: { pm: { id: "pm", name: "Memory page", sortKey: "V" } }, placements: { mem1: { id: "mem1", pageId: "pm", x: 0, y: 0 } }, snapshots: {}, annotations: {} };
      window.__memLog = log;
      window.RELAY_STORE = {
        kind: "memory",${extra}
        state: async () => ({ state: structuredClone(state), prefs: { activePage: "pm", cameras: {} }, seq }),
        snapshots: async () => [meta],
        async submit(clientId, ops) {
          const accepted = ops.map((op) => ({ seq: ++seq, op }));
          log.push(...accepted);
          for (const l of listeners) setTimeout(() => l.ops?.({ entries: accepted }), 0);
          return { accepted, rejected: [] };
        },
        since: async (s) => log.filter((e) => e.seq > s),
        savePrefs: async () => {},
        subscribe: (h) => (listeners.push(h), () => {}),
        trash: async () => {}, restore: async () => null, duplicate: async () => null, rename: async (id, label) => ({ ...meta, label }),
        info: async () => ({}),
        snapshotUrl: () => "data:text/html," + encodeURIComponent(html),
        pictureUrl: () => "",
        toolbarSnippet: () => "(memory store)",
      };
    })();
  `;

test("the canvas runs on any store (window.RELAY_STORE), not just the local server", { skip }, async () => {
  await fresh();
  const tab = await chrome.newPage();
  await tab.beforeLoad(memoryStore());
  await tab.goto(r.base + "/");
  await tab.waitFor(() => document.querySelector('#cards .card[data-id="mem1"]'));
  const names = await tab.eval(() => [...document.querySelectorAll("#pages .row.page .name")].map((n) => n.textContent));
  assert.deepEqual(names, ["Memory page"]);
  // An edit goes to the store as ops.
  await tab.eval(() => document.querySelector("#add-page").click());
  await tab.eval(() => document.activeElement?.blur?.());
  await tab.waitFor(() => window.__memLog.some((e) => e.op.entity === "pages" && e.op.kind === "create"));
  assert.deepEqual(tab.errors, []);
  assert.equal((await serverIds()).length, 0, "nothing reached the local server");
  await tab.close();
});

test("a store for someone who can view and comment: frames and pages stay put", { skip }, async () => {
  await fresh();
  const tab = await chrome.newPage();
  await tab.beforeLoad(memoryStore(`commentOnly: true,`));
  await tab.goto(r.base + "/");
  await tab.waitFor(() => document.querySelector('#cards .card[data-id="mem1"]'));
  assert.equal(await tab.eval(() => document.body.classList.contains("is-comment-only")), true);
  assert.equal(await tab.eval(() => getComputedStyle(document.querySelector("#add-page")).display), "none");
  assert.equal(await tab.eval(() => getComputedStyle(document.querySelector('[data-tool="note"]')).display) !== "none", true, "Annotate is there");
  const box = await tab.eval(() => {
    const r = document.querySelector('#cards .card[data-id="mem1"] .frame').getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + 40 };
  });
  const before = await tab.eval(() => document.querySelector('#cards .card[data-id="mem1"]').style.transform);
  await tab.drag(box, { x: box.x + 120, y: box.y + 40 }); // pans instead
  await tab.eval(() => document.querySelector("#add-page").click());
  await tab.key("Backspace");
  await new Promise((res) => setTimeout(res, 600));
  assert.equal(await tab.eval(() => window.__memLog.length), 0, "nothing but annotations is sent");
  assert.equal(await tab.eval(() => document.querySelector('#cards .card[data-id="mem1"]').style.transform), before);
  assert.equal(await tab.eval(() => document.querySelectorAll("#pages .row.page").length), 1);
  assert.deepEqual(tab.errors, []);
  await tab.close();
});

test("comments: typing @ lists people, picking one tags them, and the tag shows in the thread", { skip }, async () => {
  await fresh();
  const tab = await chrome.newPage();
  await tab.beforeLoad(memoryStore(`people: async () => ({ me: "me", people: { me: { name: "Me", color: "#333" }, u1: { name: "Sam Lee", color: "#a00" }, u2: { name: "Ana Lima", color: "#0a0" }, u3: { name: "Gone Person", color: "#00a", here: false } } }),`));
  await tab.goto(r.base + "/");
  await tab.waitFor(() => document.querySelector('#cards .card[data-id="mem1"]'));
  await new Promise((res) => setTimeout(res, 300));
  await tab.eval(() => document.querySelector('[data-tool="comment"]').click());
  const at = await tab.eval(() => {
    const r = document.querySelector('#cards .card[data-id="mem1"] .frame').getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + 60 };
  });
  await tab.drag(at, at);
  await tab.waitFor(() => document.querySelector("#thread .composer.new textarea"));
  const type = (text) => tab.eval((t) => {
    const ta = document.querySelector("#thread textarea");
    ta.focus();
    ta.setRangeText(t, ta.selectionStart, ta.selectionEnd, "end");
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    return [...document.querySelectorAll(".tag-list [role=option]")].map((x) => x.lastChild.textContent);
  }, text);
  assert.deepEqual(await type("Hi @"), ["Ana Lima", "Sam Lee"], "everyone who can open the file but you");
  assert.deepEqual(await type("le"), ["Sam Lee"], "by any word of the name");
  await tab.key("Enter"); // picks, doesn't send
  assert.equal(await tab.eval(() => document.querySelector("#thread textarea").value), "Hi @Sam Lee ");
  assert.equal(await tab.eval(() => window.__memLog.length), 0);
  const box = () => tab.eval(() => [document.querySelector("#thread textarea").value, document.querySelector("#thread .ink .tag")?.textContent]);
  assert.deepEqual(await box(), ["Hi @Sam Lee ", "@Sam Lee"], "the name is picked out as you write");
  await tab.key("Backspace"); // the whole name at once
  assert.deepEqual(await box(), ["Hi ", null]);
  await type("@le");
  await tab.key("Enter");
  await type("please");
  await tab.key("Enter");
  await tab.waitFor(() => window.__memLog.some((e) => e.op.entity === "comments"));
  const sent = await tab.eval(() => window.__memLog.find((e) => e.op.entity === "comments").op.fields);
  assert.equal(sent.text, "Hi @Sam Lee please");
  assert.deepEqual(sent.mentions, [{ id: "u1", name: "Sam Lee" }]);
  await tab.waitFor(() => document.querySelector("#thread .comment-text .tag")?.textContent === "@Sam Lee");
  assert.deepEqual(tab.errors, []);
  await tab.close();
});

test("the comments panel: opens with the Comment tool, lists and finds threads, and goes to one", { skip }, async () => {
  await fresh();
  const tab = await chrome.newPage();
  await tab.beforeLoad(memoryStore(`people: async () => ({ me: "me", people: { me: { name: "Me", color: "#333" }, u1: { name: "Sam Lee", color: "#a00" } } }),`).replace("snapshots: {}, annotations: {} };", `snapshots: {}, annotations: {},
    threads: {
      a: { id: "a", pageId: "pm", at: { x: 40, y: 40 }, author: "me", createdAt: "2026-01-01T00:00:00Z" },
      b: { id: "b", pageId: "pm", at: { x: 9000, y: 9000 }, author: "u1", createdAt: "2026-01-02T00:00:00Z" },
      c: { id: "c", pageId: "pm", at: { x: 60, y: 60 }, author: "me", createdAt: "2026-01-03T00:00:00Z", resolved: true },
      d: { id: "d", pageId: "p2", at: { x: 0, y: 0 }, author: "me", createdAt: "2026-01-04T00:00:00Z" },
    },
    comments: {
      a1: { id: "a1", threadId: "a", text: "First", author: "me", createdAt: "2026-01-01T00:00:00Z" },
      a2: { id: "a2", threadId: "a", text: "About padding", author: "u1", createdAt: "2026-01-01T01:00:00Z" },
      b1: { id: "b1", threadId: "b", text: "Far away", author: "u1", createdAt: "2026-01-02T00:00:00Z" },
      c1: { id: "c1", threadId: "c", text: "Done", author: "me", createdAt: "2026-01-03T00:00:00Z" },
      d1: { id: "d1", threadId: "d", text: "Elsewhere", author: "me", createdAt: "2026-01-04T00:00:00Z" },
    } };
    state.pages.p2 = { id: "p2", name: "Second", sortKey: "W" };`));
  await tab.goto(r.base + "/");
  await tab.waitFor(() => document.querySelector('#cards .card[data-id="mem1"]'));
  const open = () => tab.eval(() => document.body.classList.contains("comments-open"));
  const rows = () => tab.eval(() => [...document.querySelectorAll(".cp-row")].map((x) => `${x.querySelector(".cp-where").textContent}: ${x.querySelector(".cp-text").textContent}`));
  assert.equal(await open(), false);
  await tab.key("c");
  assert.equal(await open(), true);
  assert.deepEqual(await rows(), ["#4 · Second: Elsewhere", "#2 · Memory page: Far away", "#1 · Memory page: First"]);
  assert.equal(await tab.eval(() => document.querySelector(".cp-row:last-child .cp-replies").textContent), "1 reply");
  // Search looks in replies and names too.
  const search = (q) => tab.eval((q) => {
    const i = document.querySelector("#comments-search");
    i.value = q;
    i.dispatchEvent(new Event("input"));
  }, q);
  await search("PADDING");
  assert.deepEqual(await rows(), ["#1 · Memory page: First"]);
  await search("");
  const filter = (n) => tab.eval((n) => {
    document.querySelector("#comments-filter").click();
    document.querySelectorAll("#comments-filter-menu button")[n].click();
  }, n);
  await filter(0); // resolved, on the canvas as well
  assert.equal((await rows()).length, 4);
  assert.equal(await tab.eval(() => !!document.querySelector('#pins [data-thread="c"]')), true);
  await filter(1); // this page only
  assert.deepEqual(await rows(), ["#3 · Memory page · Resolved: Done", "#2 · Memory page: Far away", "#1 · Memory page: First"]);
  await filter(0);
  await filter(1);
  // Clicking one far away slides to it and opens it; one on another page goes there.
  const go = (id) => tab.eval((id) => document.querySelector(`.cp-row[data-thread="${id}"]`).click(), id);
  await go("b");
  await new Promise((res) => setTimeout(res, 500));
  const pin = await tab.eval(() => {
    const p = document.querySelector('#pins [data-thread="b"]').getBoundingClientRect();
    const t = document.querySelector("#thread").getBoundingClientRect();
    return { in: p.left > 0 && p.top > 0 && p.bottom < innerHeight, clear: t.right <= innerWidth - 260, text: document.querySelector("#thread .comment-text").textContent };
  });
  assert.deepEqual(pin, { in: true, clear: true, text: "Far away" });
  await go("d");
  await tab.waitFor(() => document.querySelector("#thread .comment-text")?.textContent === "Elsewhere");
  assert.match(await tab.eval(() => location.hash), /page=p2/);
  await tab.eval(() => document.querySelector('[data-tool="select"]').click());
  assert.equal(await open(), false);
  assert.deepEqual(tab.errors, []);
  await tab.close();
});

test("unread comments: a blue pin and a dot in the panel until opened, and again if marked unread", { skip }, async () => {
  await fresh();
  const tab = await chrome.newPage();
  await tab.beforeLoad(memoryStore(`reads: async () => ({ since: "2026-01-02T12:00:00.000Z", threads: { seen: "2026-01-05T00:00:00.000Z" } }), saveReads: async (t) => { (window.__saved ||= []).push(t); return true; },
    people: async () => ({ me: "me", people: { me: { name: "Me", color: "#333" }, u1: { name: "Sam Lee", color: "#a00" } } }),`).replace("snapshots: {}, annotations: {} };", `snapshots: {}, annotations: {}, threads: {}, comments: {} };
    const add = (id, n, author, at) => {
      state.threads[id] = { id, pageId: "pm", at: { x: n * 120, y: 40 }, author, createdAt: at };
      state.comments[id + "1"] = { id: id + "1", threadId: id, text: id, author, createdAt: at };
    };
    add("old", 0, "u1", "2026-01-01T00:00:00.000Z");
    add("fresh", 1, "u1", "2026-01-03T00:00:00.000Z");
    add("seen", 2, "u1", "2026-01-04T00:00:00.000Z");
    add("mine", 3, "me", "2026-01-04T00:00:00.000Z");
    window.__reply = () => {
      const e = { seq: ++seq, op: { opId: "r" + seq, clientId: "other", kind: "create", entity: "comments", id: "reply" + seq, fields: { threadId: "mine", text: "Hi", author: "u1", createdAt: "2026-01-06T00:00:00.000Z" } } };
      log.push(e);
      for (const l of listeners) l.ops({ entries: [e] });
    };`));
  await tab.goto(r.base + "/");
  await tab.waitFor(() => document.querySelector("#pins .cpin.unread"));
  const pins = () => tab.eval(() => [...document.querySelectorAll("#pins .cpin.unread")].map((x) => x.dataset.thread));
  const dots = () => tab.eval(() => [...document.querySelectorAll(".cp-row:has(.cp-unread)")].map((x) => x.dataset.thread));
  assert.deepEqual(await pins(), ["fresh"], "not older ones, ones you've seen, or your own");
  await tab.key("c");
  assert.deepEqual(await dots(), ["fresh"]);
  await tab.eval(() => window.__reply()); // someone answers yours
  assert.deepEqual([await pins(), await dots()], [["fresh", "mine"], ["mine", "fresh"]]);
  await tab.eval(() => document.querySelector('.cp-row[data-thread="fresh"]').click());
  assert.deepEqual([await pins(), await dots()], [["mine"], ["mine"]]);
  assert.deepEqual(await tab.eval(() => window.__saved), [{ fresh: "2026-01-03T00:00:00.000Z" }]);
  // Marking it unread closes it.
  await tab.eval(() => document.querySelector('#thread [title="More options"]').click());
  await tab.eval(() => [...document.querySelectorAll("#thread .thread-menu button")].find((b) => b.textContent === "Mark as unread").click());
  assert.deepEqual([await pins(), await dots()], [["fresh", "mine"], ["mine", "fresh"]]);
  assert.deepEqual(await tab.eval(() => [window.__saved.at(-1), document.querySelector("#thread").hidden]), [{ fresh: "" }, true]);
  // Only unread.
  await tab.eval(() => {
    document.querySelector("#comments-filter").click();
    document.querySelector("#comments-filter-menu button").click();
  });
  assert.deepEqual(await tab.eval(() => [...document.querySelectorAll(".cp-row")].map((x) => x.dataset.thread)), ["mine", "fresh"]);
  assert.deepEqual(tab.errors, []);
  await tab.close();
});

test("⌘F finds text in every frame on the page, highlights it, and goes to it", { skip }, async () => {
  await fresh();
  const one = await r.snap({ label: "One", page: "p1" }, `<!doctype html><html><body style="margin:20px;font:16px sans-serif">
    <h1>Hello world</h1><p>Say HEL<b>LO</b> again</p><p style="display:none">hello hidden</p><p style="visibility:hidden">hello unseen</p>
    <p style="position:absolute;width:1px;height:1px;overflow:hidden">hello reader</p><p>he</p><p>llo</p>
    <iframe srcdoc="<p>hello inside</p>" width="300" height="80"></iframe></body></html>`);
  const two = await r.snap({ label: "Two", page: "p1" }, `<!doctype html><html><body style="margin:0;font:16px sans-serif">
    <div id="list" style="height:200px;overflow:auto">${Array.from({ length: 60 }, (_, i) => `<p>Row ${i}</p>`).join("")}<p>the needle, hello</p></div></body></html>`);
  await page.waitFor(() => document.querySelectorAll("#cards .card").length === 2);
  await settle();
  const zoomed = await page.eval(() => document.querySelector("#zoom").textContent);
  await page.key("f", { meta: true });
  await page.waitFor(() => !document.querySelector("#find").hidden && document.activeElement.id === "find-text");
  const type = (q) => page.eval((q) => {
    const i = document.querySelector("#find-text");
    i.value = q;
    i.dispatchEvent(new Event("input", { bubbles: true }));
  }, q);
  const count = () => page.eval(() => document.querySelector("#find-count").textContent);
  const until = (text) => page.waitFor((t) => document.querySelector("#find-count").textContent === t, { args: [text], timeout: 15000 });
  await type("hello");
  await until("1/4"); // heading, across <b>, in the iframe, and down the list; not hidden text or across blocks
  assert.equal(await page.eval(() => document.querySelector("#zoom").textContent), zoomed, "typing doesn't zoom");
  const boxes = () => page.eval((id) => [...document.querySelectorAll(`.card[data-id="${id}"] .finds path`)].map((p) => (p.getAttribute("d").match(/M/g) || []).length), one.id);
  assert.deepEqual(await boxes(), [2, 1]);
  // The highlight is where the text is.
  const off = await page.eval((id) => {
    const card = document.querySelector(`.card[data-id="${id}"]`);
    const [, x, y, right] = card.querySelector(".finds .current").getAttribute("d").match(/^M([\d.]+) ([\d.]+)H([\d.]+)/).map(Number);
    return { x, y, right };
  }, one.id);
  assert.ok(Math.abs(off.x - 19) < 1 && off.right > 80 && off.right < 130, JSON.stringify(off));
  // Back round to the last one: its list is scrolled to it.
  await page.eval(() => document.querySelector('[data-find="-1"]').click());
  await until("4/4");
  await page.waitFor((id) => document.querySelector(`.card[data-id="${id}"] iframe`)?.contentDocument?.querySelector("#list")?.scrollTop > 500, { args: [two.id], timeout: 8000 });
  await page.waitFor((id) => document.querySelector(`.card[data-id="${id}"] .finds .current`)?.getAttribute("d"), { args: [two.id] });
  assert.equal(await page.eval(() => document.querySelector("#viewport").scrollTop + document.querySelector("#viewport").scrollLeft), 0);
  assert.equal(await count(), "4/4");
  await page.eval(() => document.querySelector('[data-find="1"]').click());
  await until("1/4");
  await type("nothing like it");
  await until("0/0");
  await type("needle");
  await until("1/1");
  // An app's screen: its elements' names, once each.
  await r.snap({ label: "Phone", page: "p1", kind: "image", image: { w: 390, h: 800, elements: 2 }, viewport: { w: 390, h: 800 }, docHeight: 800 }, `<!doctype html><html><body style="margin:0">
    <div class="el" data-label="Button · Sign in" aria-label="Sign in" style="position:absolute;left:20px;top:100px;width:200px;height:50px"></div>
    <div class="el" data-label="Text · Sign in" aria-label="Sign in" style="position:absolute;left:60px;top:110px;width:80px;height:20px"></div></body></html>`);
  await type("sign in");
  await page.waitFor(() => document.querySelector(".finds .current")?.getAttribute("d") === "M59.0 109.0H141.0V131.0H59.0Z");
  assert.equal(await count(), "1/1");
  await page.key("Escape");
  assert.deepEqual(await page.eval(() => [document.querySelector("#find").hidden, document.querySelectorAll(".finds").length, document.querySelectorAll(".find-reader").length]), [true, 0, 0]);
  assert.deepEqual(page.errors, []);
});

test("resolving a comment hides it at once, unless resolved ones are showing", { skip }, async () => {
  await fresh();
  const tab = await chrome.newPage();
  await tab.beforeLoad(memoryStore(`people: async () => ({ me: "me", people: { me: { name: "Me", color: "#333" } } }),`).replace("annotations: {} };", `annotations: {}, threads: {}, comments: {} };
    for (const [i, id] of ["a", "b"].entries()) {
      state.threads[id] = { id, pageId: "pm", at: { x: 60 + i * 150, y: 60 }, author: "me", createdAt: "2026-01-0" + (i + 1) + "T00:00:00.000Z" };
      state.comments[id + "1"] = { id: id + "1", threadId: id, text: id, author: "me", createdAt: "2026-01-0" + (i + 1) + "T00:00:00.000Z" };
    }`));
  await tab.goto(r.base + "/");
  await tab.waitFor(() => document.querySelectorAll("#pins .cpin").length === 2);
  await tab.key("c");
  const resolve = (id) => tab.eval((id) => {
    document.querySelector(`.cp-row[data-thread="${id}"]`).click();
    document.querySelector('#thread [title="Resolve"]').click();
    const ids = (sel) => [...document.querySelectorAll(sel)].map((x) => x.dataset.thread);
    return [document.querySelector("#thread").hidden, ids("#pins .cpin"), ids(".cp-row")];
  }, id);
  assert.deepEqual(await resolve("a"), [true, ["b"], ["b"]]);
  await tab.eval(() => {
    document.querySelector("#comments-filter").click();
    [...document.querySelectorAll("#comments-filter-menu button")].find((b) => b.textContent.includes("Show resolved")).click();
  });
  const [hidden, pins, rows] = await resolve("b");
  assert.deepEqual([hidden, pins.sort(), rows.sort()], [false, ["a", "b"], ["a", "b"]]);
  assert.deepEqual(tab.errors, []);
  await tab.close();
});

test("dragging a comment moves it; a click still opens it; only its author or an editor can", { skip }, async () => {
  await fresh();
  const open = async (extra = "") => {
    const tab = await chrome.newPage();
    await tab.beforeLoad(memoryStore(`${extra} people: async () => ({ me: "me", people: { me: { name: "Me", color: "#333" }, you: { name: "You", color: "#555" } } }),`).replace("annotations: {} };", `annotations: {}, threads: {}, comments: {} };
      for (const [i, id] of ["me", "you"].entries()) {
        state.threads[id] = { id, pageId: "pm", at: { x: -100, y: 60 + i * 150 }, author: id, createdAt: "2026-01-01T00:00:00.000Z" };
        state.comments[id + "1"] = { id: id + "1", threadId: id, text: id, author: id, createdAt: "2026-01-01T00:00:00.000Z" };
      }`));
    await tab.goto(r.base + "/");
    await tab.waitFor(() => document.querySelectorAll("#pins .cpin").length === 2 && document.querySelector('#cards .card[data-id="mem1"]'));
    await new Promise((res) => setTimeout(res, 300));
    return tab;
  };
  const pin = (tab, id) => tab.eval((id) => {
    const b = document.querySelector(`#pins .cpin[data-thread="${id}"]`).getBoundingClientRect();
    return { x: Math.round(b.x + 12), y: Math.round(b.bottom - 12) };
  }, id);
  const moves = (tab) => tab.eval(() => window.__memLog.map((e) => e.op).filter((o) => o.entity === "threads").map((o) => [o.kind, o.id, Object.keys(o.fields).join(), !!o.fields.at?.snap]));
  const isOpen = (tab) => tab.eval(() => !document.querySelector("#thread").hidden);

  const tab = await open();
  // Onto empty canvas: it stays where it's dropped, and its thread stays shut.
  const from = await pin(tab, "you");
  const to = { x: from.x + 30, y: from.y + 60 };
  await tab.drag(from, to);
  const now = await pin(tab, "you");
  assert.ok(Math.abs(now.x - to.x) <= 2 && Math.abs(now.y - to.y) <= 2, JSON.stringify({ to, now }));
  assert.equal(await isOpen(tab), false);
  // Onto a frame: it belongs to the frame from then on.
  const frame = await tab.eval(() => {
    const b = document.querySelector('#cards .card[data-id="mem1"] .frame').getBoundingClientRect();
    return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) };
  });
  await tab.drag(await pin(tab, "me"), frame);
  await tab.waitFor(() => window.__memLog.map((e) => e.op).filter((o) => o.entity === "threads").length === 2);
  assert.deepEqual(await moves(tab), [["patch", "you", "at", false], ["patch", "me", "at", true]]);
  // Escape part-way puts it back.
  const before = await pin(tab, "you");
  await tab.mouse("mouseMoved", before.x, before.y, { buttons: 0 });
  await tab.mouse("mousePressed", before.x, before.y);
  await tab.mouse("mouseMoved", before.x + 40, before.y + 40);
  await tab.key("Escape");
  await tab.mouse("mouseReleased", before.x + 40, before.y + 40);
  assert.deepEqual(await pin(tab, "you"), before);
  // A click opens and closes it, and moves nothing.
  await tab.drag(before, before, 1);
  assert.equal(await isOpen(tab), true);
  await tab.drag(before, before, 1);
  assert.equal(await isOpen(tab), false);
  assert.equal((await moves(tab)).length, 2);
  assert.deepEqual(tab.errors, []);
  await tab.close();

  // Someone who can only comment moves their own, not others'.
  const guest = await open("commentOnly: true,");
  const theirs = await pin(guest, "you");
  await guest.drag(theirs, { x: theirs.x + 30, y: theirs.y + 60 });
  assert.deepEqual(await pin(guest, "you"), theirs);
  const own = await pin(guest, "me");
  await guest.drag(own, { x: own.x + 30, y: own.y + 60 });
  await guest.waitFor(() => window.__memLog.map((e) => e.op).some((o) => o.entity === "threads"));
  assert.deepEqual(await moves(guest), [["patch", "me", "at", false]]);
  assert.deepEqual(guest.errors, []);
  await guest.close();
});

test("who's in the file: each person once, you first, and the rest counted", { skip }, async () => {
  await fresh();
  const tab = await chrome.newPage();
  await tab.beforeLoad(memoryStore(`people: async () => ({ me: "me", people: { me: { name: "Jo", color: "#333333" }, ana: { name: "Ana", color: "#15803d" } } }),
    here: (me, cb) => { window.__me = me; window.__here = cb; },`));
  await tab.goto(r.base + "/");
  await tab.waitFor(() => window.__here);
  const shown = (who) => tab.eval((who) => {
    if (who) window.__here(who);
    return [...document.querySelectorAll("#here li")].map((li) => [li.textContent, li.dataset.tip, li.style.background]);
  }, who);
  const me = ["J", "Jo (you)", "rgb(51, 51, 51)"];
  const ana = ["A", "Ana", "rgb(21, 128, 61)"];
  assert.deepEqual(await tab.eval(() => window.__me), { id: "me", name: "Jo", color: "#333333" });
  assert.deepEqual(await shown(), [me], "you, before anyone else");
  // Two tabs are one person, and a name the server gives wins over what they say.
  assert.deepEqual(await shown([{ id: "ana", name: "Not Ana", color: "#000000" }, { id: "me" }, { id: "ana" }]), [me, ana]);
  // Here through the link: what they say, but a colour is only ever a colour.
  assert.deepEqual(await shown([{ id: "x", name: "Guest", color: "url(http://evil.test/)" }]), [me, ["G", "Guest", "rgb(138, 138, 138)"]]);
  const many = ["b", "c", "d", "e", "f"].map((id) => ({ id, name: id, color: "#111111" }));
  assert.deepEqual((await shown(many)).map((p) => p[0]), ["J", "B", "C", "D", "+2"]);
  assert.equal((await shown(many)).at(-1)[1], "e, f");
  assert.deepEqual(await shown([]), [me], "offline, or they've gone");
  assert.deepEqual(tab.errors, []);
  await tab.close();
});

test("a comment for an AI agent: its element outlined, named and described, and cropped from the picture", { skip }, async () => {
  await fresh();
  const tab = await chrome.newPage();
  const page = `<!doctype html><html><body style="margin:0"><div class="bar"><button class="buy md:w-2" data-relay-x="1" style="position:absolute;left:100px;top:200px;width:120px;height:40px;margin:0;background-image:url(data:image/png;base64,${"A".repeat(80)})">Check  out</button><button class="buy">Other</button></div></body></html>`;
  await tab.beforeLoad(memoryStore(`people: async () => ({ me: "me", people: { me: { name: "Jo", color: "#333333" }, ana: { name: "Ana", color: "#15803d" } } }),`)
    .replace(/const html = .*;/, () => `const html = ${JSON.stringify(page)};`)
    .replace("docHeight: 600,", "docHeight: 600, preview: { v: 1, w: 800, h: 600, r: 2 },")
    .replace('pictureUrl: () => ""', 'pictureUrl: () => { const c = document.createElement("canvas"); c.width = 1600; c.height = 1200; const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, 1600, 1200); return c.toDataURL(); }')
    .replace('snapshotUrl: () => "data:text/html," + encodeURIComponent(html)', 'snapshotUrl: () => (window.__page ??= URL.createObjectURL(new Blob([html], { type: "text/html" })))')
    .replace("annotations: {} };", `annotations: {}, threads: {}, comments: {} };
      const at = { el: { snap: "mem1", path: [[1, 0, 0]], dx: 60, dy: 20, label: "button.buy", rel: { x: 160, y: 220 } }, free: { x: -100, y: 60 } };
      for (const id of ["el", "free"]) {
        state.threads[id] = { id, pageId: "pm", at: at[id], author: "ana", createdAt: "2026-01-01T00:00:00.000Z" };
        state.comments[id + "1"] = { id: id + "1", threadId: id, text: "Make it green\\nand bigger", author: "ana", createdAt: "2026-01-01T00:00:00.000Z" };
      }
      state.comments.el2 = { id: "el2", threadId: "el", text: "Agreed", author: "me", createdAt: "2026-01-02T00:00:00.000Z" };`));
  await tab.goto(r.base + "/");
  await tab.waitFor(() => document.querySelectorAll("#pins .cpin").length === 2);
  await tab.key("c");
  const open = async (id) => {
    await tab.eval((id) => {
      document.querySelector(`.cp-row[data-thread="${id}"]`).click();
      window.__copied = [];
      window.__types = [];
      navigator.clipboard.writeText = async (s) => void window.__copied.push(s);
      navigator.clipboard.write = async ([i]) => void (window.__copied.push(await i.getType("image/png"), await (await i.getType("text/plain")).text()), window.__types.push([...i.types].sort().join()));
    }, id);
  };
  const forAgent = async () => {
    await tab.eval(() => {
      document.querySelector('#thread [title="More options"]').click();
      [...document.querySelectorAll(".thread-menu button")].find((b) => b.textContent.startsWith("Copy for AI agent")).click();
    });
    await tab.waitFor(() => document.querySelector(".agent-prompt")?.textContent);
    return tab.eval(() => [document.querySelector(".agent-prompt").textContent, [...document.querySelectorAll(".agent footer button")].map((b) => b.textContent)]);
  };
  await open("el");
  await tab.waitFor(() => document.querySelector("#thread-ink rect"));
  assert.deepEqual(await tab.eval(() => [["x", "y", "width", "height"].map((k) => +document.querySelector("#thread-ink rect").getAttribute(k)), document.querySelector("#thread-ink text"), document.querySelector(".thread-on").textContent]), [[100, 200, 120, 40], null, "button.buy"]);
  const [prompt, buttons] = await forAgent();
  assert.deepEqual(buttons, ["Copy prompt"]);
  for (const part of ["> **Ana:** Make it green\n> and bigger\n>\n> **Jo:** Agreed", "- Page: http://example.test/ (Memory)", "- Browser window: 800 × 600", "- Element: `button.buy`, which reads “Check out”", "- Selector: `button.buy:nth-of-type(1)`", "- Place: 120 × 40 at 100, 200", "#comment=el", "outlined in blue", "url(&quot;data:…&quot;)"])
    assert.ok(prompt.includes(part) || (part.startsWith("url") && prompt.includes("url(data:…)")), `${part}\n\n${prompt}`);
  assert.ok(!prompt.includes("data-relay") && !prompt.includes("AAAA"));
  // The screenshot: the picture at its own sharpness, blue on the element's edge, and nothing over what it says.
  const shot = await tab.eval(async () => {
    for (const b of document.querySelectorAll(".agent footer button")) b.click();
    await new Promise((res) => setTimeout(res, 300));
    const b = await createImageBitmap(window.__copied.find((c) => c instanceof Blob));
    const c = new OffscreenCanvas(b.width, b.height);
    const g = c.getContext("2d");
    g.drawImage(b, 0, 0);
    const px = (x, y) => [...g.getImageData(x * 2, y * 2, 1, 1).data].slice(0, 3).join();
    return { size: [b.width, b.height], edge: px(98, 210), middle: px(160, 220), away: px(400, 400), text: window.__copied.some((c) => typeof c === "string" && c.startsWith("Please address")), types: window.__types };
  });
  assert.deepEqual(shot, { size: [1600, 1200], edge: "13,153,255", middle: "255,255,255", away: "255,255,255", text: true, types: ["image/png,text/plain"] });
  await tab.key("Escape");
  await tab.waitFor(() => !document.querySelector(".agent"));
  assert.deepEqual(await tab.eval(() => [document.querySelectorAll(".agent, .find-reader").length, document.querySelector("#thread").hidden]), [0, false], "only the window closes");
  // On empty canvas: just the comment.
  await open("free");
  const [plain, only] = await forAgent();
  assert.deepEqual([only, plain.includes("not on a page"), plain.includes("screenshot")], [["Copy prompt"], true, false]);
  assert.equal(await tab.eval(() => document.querySelectorAll("#thread-ink *").length), 0);
  assert.deepEqual(tab.errors, []);
  await tab.close();
});

test("commenting aims like annotating: outlines, follows in the element tree, and starts from it", { skip }, async () => {
  await fresh();
  const tab = await chrome.newPage();
  const page = `<!doctype html><html><body style="margin:0"><main><button id="buy" style="position:absolute;left:100px;top:200px;width:120px;height:40px;margin:0">Buy</button><a id="more" style="position:absolute;left:300px;top:200px;width:80px;height:20px">More</a></main></body></html>`;
  await tab.beforeLoad(memoryStore(`people: async () => ({ me: "me", people: { me: { name: "Jo", color: "#333333" } } }),`)
    .replace(/const html = .*;/, () => `const html = ${JSON.stringify(page)};`)
    .replace('snapshotUrl: () => "data:text/html," + encodeURIComponent(html)', 'snapshotUrl: () => (window.__page ??= URL.createObjectURL(new Blob([html], { type: "text/html" })))'));
  await tab.goto(r.base + "/");
  await tab.waitFor(() => document.querySelector('#cards .card[data-id="mem1"] iframe')?.contentDocument?.querySelector("#buy"));
  await new Promise((res) => setTimeout(res, 400));
  const at = (x, y) => tab.eval((x, y) => {
    const b = document.querySelector('#cards .card[data-id="mem1"] .frame').getBoundingClientRect();
    const k = b.width / 800;
    return { x: Math.round(b.x + x * k), y: Math.round(b.y + y * k) };
  }, x, y);
  const hover = async (p) => tab.mouse("mouseMoved", p.x, p.y, { buttons: 0 });
  const click = async (p) => (await hover(p), await tab.mouse("mousePressed", p.x, p.y), await tab.mouse("mouseReleased", p.x, p.y));
  const look = () => tab.eval(() => {
    const box = (sel) => ((r) => r && ["x", "y", "width", "height"].map((k) => +r.getAttribute(k)).join())(document.querySelector(sel));
    const line = (sel) => document.querySelector(sel)?._el?.id || null;
    return { hover: box("#hover rect"), thread: box("#thread-ink rect"), hovered: line(".el-row.hovered"), selected: line(".el-row.selected"), open: !document.querySelector("#thread").hidden };
  });
  await tab.key("c");
  // Pointing outlines the element and shows its line; on the empty page, the frame.
  await hover(await at(160, 230));
  assert.deepEqual(await look(), { hover: "100,200,120,40", thread: null, hovered: "buy", selected: null, open: false });
  await hover(await at(600, 500));
  assert.equal((await look()).hover, "0,0,800,600");
  // Commenting on it: outlined and its line selected, as long as the comment's open.
  await click(await at(160, 230));
  assert.deepEqual(await look(), { hover: null, thread: "100,200,120,40", hovered: null, selected: "buy", open: true });
  await hover(await at(340, 210));
  assert.equal((await look()).hover, null, "not aiming: a click would only close this one");
  await tab.key("Escape");
  assert.deepEqual([(await look()).selected, (await look()).thread], [null, null]);
  // A line in the tree starts a comment on its element.
  await tab.key("c");
  const clickLine = (id, what = "") => tab.eval((id, what) => {
    const row = [...document.querySelectorAll(".el-row")].find((l) => l._el?.id === id);
    const el = what ? row.querySelector(what) : row;
    el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    el.click();
  }, id, what);
  await clickLine("more");
  assert.deepEqual(await look(), { hover: null, thread: "300,200,80,20", hovered: null, selected: "more", open: true });
  await tab.eval(() => {
    const ta = document.querySelector("#thread textarea");
    ta.value = "Say where it goes";
    ta.dispatchEvent(new Event("input"));
    document.querySelector("#thread .send").click();
  });
  await tab.waitFor(() => document.querySelector(".el-comments"));
  const sent = await tab.eval(() => window.__memLog.map((e) => e.op).find((o) => o.entity === "threads").fields.at);
  assert.deepEqual([sent.snap, sent.path, sent.dx, sent.dy, sent.label], ["mem1", [[1, 0, 1]], 40, 10, "a#more"]);
  // Its line has a bubble that opens it, with any tool.
  await tab.key("Escape");
  await tab.eval(() => document.querySelector('[data-tool="select"]').click());
  await tab.eval(() => document.querySelector('#thread [title="Close"]')?.click());
  assert.equal((await look()).open, false);
  await clickLine("more", ".el-comments");
  assert.deepEqual([(await look()).open, (await look()).selected], [true, "more"]);
  // Other tools still annotate from the tree.
  await clickLine("buy");
  assert.equal(await tab.eval(() => [document.querySelector("#thread").hidden, document.querySelectorAll("#notes .note").length].join()), "true,1");
  assert.deepEqual(tab.errors, []);
  await tab.close();
});

test("a store you can only view: the canvas is view-only, and Share asks the store", { skip }, async () => {
  await fresh();
  const tab = await chrome.newPage();
  await tab.beforeLoad(memoryStore(`readOnly: true, share: () => (window.__shared = (window.__shared || 0) + 1),`));
  await tab.goto(r.base + "/");
  await tab.waitFor(() => document.querySelector('#cards .card[data-id="mem1"]'));
  assert.equal(await tab.eval(() => document.body.classList.contains("is-view-only")), true);
  assert.match(await tab.eval(() => document.querySelector("#view-only").textContent), /View only — Sign in to add comments/);
  assert.equal(await tab.eval(() => document.querySelector("#share").hidden), false);
  await tab.eval(() => document.querySelector("#share").click());
  assert.equal(await tab.eval(() => window.__shared), 1);
  // Edits don't happen: dragging a frame sends nothing.
  const box = await tab.eval(() => {
    const r = document.querySelector('#cards .card[data-id="mem1"] .frame').getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + 40 };
  });
  await tab.drag(box, { x: box.x + 120, y: box.y + 40 });
  await new Promise((res) => setTimeout(res, 500));
  assert.equal(await tab.eval(() => window.__memLog.length), 0);
  assert.deepEqual(tab.errors, []);
  await tab.close();
});
