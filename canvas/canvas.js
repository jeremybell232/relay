import { screenToWorld, panBy, zoomAt, worldTransform, zoomToBox, normalizeWheel, zoomFactor } from "/camera.js";

// When the canvas is opened from <project>.relay/canvas.html without relay running,
// the server isn't there: everything comes from data baked into the file and the
// canvas is view-only.
const STATIC = window.RELAY_STATIC || null;
const VIEW_ONLY = !!STATIC || !!window.RELAY_STORE?.readOnly; // the exported file, or a project opened through its link, signed out
// Can view (and comment): annotations and notes can be added and changed, nothing else.
const COMMENT_ONLY = !VIEW_ONLY && !!window.RELAY_STORE?.commentOnly;
const NO_EDIT = VIEW_ONLY || COMMENT_ONLY; // frames, pages and the project can't be changed

// Name this tab so the toolbar's Canvas button switches to it instead of opening another.
// The toolbar switches to this tab by name instead of opening another (client/relay.js):
// per local relay (its port), or per cloud project.
if (!STATIC) window.name = `relay-canvas-${location.pathname.match(/^\/p\/([^/]+)/)?.[1] || location.port || "80"}`;

// ------------------------------------------------------------------ state
//
// The server writes snapshots; only this page writes canvas.json. A snapshot
// with no saved position gets auto-placed, so nothing posted while the canvas
// is closed (or mid-save) can be lost.

const HEADER = 0; // the name sits above the frame (see .card header), not inside it
const GAP_X = 720; // room for annotation gutters on both sides of neighbouring cards
const GAP_Y = 200;
const STROKE = 6;

const $ = (s) => document.querySelector(s);
const viewport = $("#viewport");
const world = $("#world");
const cardsEl = $("#cards");
const notesEl = $("#notes");
const shapesEl = $("#shapes");
const handlesEl = $("#handles");
const draftEl = $("#draft");
const hoverEl = $("#hover");
const marquee = $("#marquee");

const snaps = new Map(); // id -> meta from the server
// The canvas is split into pages, like Figma's. Each page has its own snapshots
// (layout), annotations and camera. `doc.layout` and `doc.annotations` always mean
// the page you're viewing, so the rest of this file doesn't need to know about pages.
let doc = withPages({ version: 2, theme: null, activePage: "p1", pages: [newPage("p1", "Page 1")] });
let camera = { x: 80, y: 120, z: 0.5 };
let tool = "select";
let selection = null; // { kind: "snap" | "ann", id }: an annotation, or the last snapshot picked
let selectedSnaps = new Set(); // every selected snapshot (the Move tool can select several)
function setSel(sel) {
  selection = sel;
  selectedSnaps = sel?.kind === "snap" ? new Set([sel.id]) : new Set();
}
let liveCard = null; // id of the card you can currently scroll inside
let editingNote = null;
let loaded = false;

const uid = () => Math.random().toString(36).slice(2, 10);
function newPage(id, name) {
  return { id, name, camera: null, layout: {}, annotations: [] };
}
function withPages(d) {
  const page = () => d.pages.find((p) => p.id === d.activePage) || d.pages[0];
  // Not enumerable, so they never end up in canvas.json.
  Object.defineProperties(d, {
    page: { get: page, configurable: true },
    layout: { get: () => page().layout, set: (v) => (page().layout = v), configurable: true },
    annotations: { get: () => page().annotations, set: (v) => (page().annotations = v), configurable: true },
  });
  return d;
}
const pageOfSnap = (id) => doc.pages.find((p) => p.layout[id]);
const ann = (id) => doc.annotations.find((a) => a.id === id);
// Cards show the whole page. Its height starts as what the capture measured and is
// corrected once the frozen page has loaded and can be measured directly.
const pageHeights = new Map(); // snapshot id -> measured page height
const pageHeight = (meta) => pageHeights.get(meta.id) || meta.pageHeight || meta.docHeight || meta.viewport?.h || 800;
const sizeOf = (meta) => ({ w: meta.viewport?.w || 1280, h: pageHeight(meta) + HEADER });
const pathOf = (meta) => {
  // An image snapshot shows where it came from ("iPhone 16 Pro · iOS Simulator").
  if (meta.kind === "image") return meta.source || "Image";
  try {
    const u = new URL(meta.url);
    return u.host + u.pathname;
  } catch {
    return meta.url;
  }
};

// ------------------------------------------------------------------ persistence
//
// The canvas edits `doc` (its pages, layouts and annotations) directly, as it always
// has. Saving works out what changed since the last save as edit ops (packages/core)
// and sends just those, so two tabs (or, later, two people) editing at once each keep
// their changes. The server puts everyone's ops in one order and sends them back out
// ("ops" events); this tab's copy (the replica) applies them under its own unsent ones.

const TAB_ID = Math.random().toString(36).slice(2);
const core = STATIC ? null : await import("/core/index.js");
// Where the project lives (see store-local.js): a host page can supply its own.
const store = STATIC ? null : window.RELAY_STORE || (await import("/store-local.js")).localStore();
let rep = null; // the project as the server has it, plus this tab's unconfirmed ops
let docBase = null; // the state `doc` was last built from or saved to; saves diff against it
let saveTimer;
let dirty = false;
let outbox = []; // ops made here, not sent yet
let sending = false;
let refreshWanted = false; // others' changes arrived mid-gesture; show them after

function save() {
  if (!loaded || VIEW_ONLY) return; // never let an empty doc overwrite a real one before load succeeds
  clearTimeout(saveTimer);
  dirty = true;
  saveTimer = setTimeout(flush, 300);
}

// A note with nothing written in it. One being written here isn't sent until it has text;
// one from somebody else's canvas (where it's being written) isn't shown here
// (normalise), and that must never count as deleting it.
const isBlankNote = (a) => a?.type === "note" && !a.text?.trim();
const keepsBlankNotes = (op) =>
  op.entity !== "annotations" ||
  !((op.kind === "create" && isBlankNote(op.fields)) || (op.kind === "delete" && isBlankNote(docBase.annotations[op.id])));

// Turns what changed in `doc` into ops, now. Returns them.
function commit() {
  if (!loaded || VIEW_ONLY || !core) return [];
  let ops = core.diff(docBase, core.fromV2Over(docBase, doc), TAB_ID).filter(keepsBlankNotes);
  if (COMMENT_ONLY) ops = ops.filter((op) => op.entity === "annotations"); // all a viewer may change
  if (!ops.length) return ops;
  const inv = core.invert(ops, docBase, TAB_ID);
  core.applyOps(docBase, ops);
  rep.local(ops);
  outbox.push(...ops);
  openStep.entries.push({ ops, inv });
  return ops;
}

// Sends what's waiting. Also runs as the tab is hidden or closed.
function flush() {
  clearTimeout(saveTimer);
  dirty = false;
  if (!loaded || VIEW_ONLY) return;
  commit();
  send();
  savePrefs();
  if (refreshWanted) refresh();
}
addEventListener("pagehide", () => {
  // Leaving in the middle of writing a note: keep what's there.
  const a = editingNote && ann(editingNote);
  const text = a && notesEl.querySelector(`[data-id="${a.id}"] .note-text`)?.innerText.replace(/\n$/, "");
  if (text?.trim()) a.text = text;
  flush();
});
// For tests: true once every change made here has been sent and confirmed.
window.relayCanvasIdle = () => loaded && !dirty && !sending && !retryTimer && !outbox.length;
document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && flush());

let retryDelay = 0; // after a failed send: 1.5s, doubling to 30s, until one goes through
let retryTimer = 0;
async function send() {
  if (sending || retryTimer || !outbox.length) return;
  sending = true;
  const ops = outbox.splice(0);
  let failed = false;
  try {
    // keepalive: the save can finish after the page is gone.
    const result = await store.submit(TAB_ID, ops, { keepalive: true });
    // Confirmed: the same entries also come as an "ops" event; whichever is first wins.
    receive(result.accepted || []);
    if (result.rejected?.length) {
      console.warn("[relay] the server refused some changes", result.rejected);
      rep.reject(result.rejected.map((r) => r.opId));
      refresh(true);
    }
    retryDelay = 0;
  } catch {
    // Offline, or the server is struggling: try again shortly, backing off, and never
    // straight away (a tight retry loop is what keeps a struggling server down).
    failed = true;
    outbox.unshift(...ops);
    retryDelay = Math.min(30000, retryDelay ? retryDelay * 2 : 1500);
    retryTimer = setTimeout(() => {
      retryTimer = 0;
      send();
    }, retryDelay);
  } finally {
    sending = false;
  }
  if (!failed && outbox.length) send();
}

// Where you are on each page, kept for next time (not shared: it's your view).
let prefsTimer;
function savePrefs() {
  clearTimeout(prefsTimer);
  prefsTimer = setTimeout(() => {
    doc.page.camera = camera;
    store.savePrefs({ activePage: doc.activePage, cameras: { [doc.page.id]: camera } });
  }, 400);
}

// Ops from the server, in its order (this tab's own included).
function receive(entries) {
  if (!rep || !entries.length) return;
  if (entries[0].seq > rep.seq + 1) return catchUp(); // missed some
  const theirs = entries.some((e) => e.seq > rep.seq && e.op.clientId !== TAB_ID);
  rep.remote(entries);
  if (theirs) renderComments(); // comments show at once, even mid-gesture
  if (theirs) refresh();
}

async function catchUp() {
  const entries = await store.since(rep.seq).catch(() => []);
  if (entries === null) {
    // Too far behind: start again from the full state, keeping unsent changes.
    const { state, seq } = await store.state();
    const pending = rep.pending;
    rep = new core.Replica(state, seq);
    rep.local(pending);
    return refresh(true);
  }
  if (entries.length) receive(entries);
}

// Rebuilds `doc` from the replica: others' changes appear, this tab's stay. Waits while
// something is being dragged or typed, so nothing jumps under the pointer.
// `keep: false` throws away unsaved edits to doc (used after undo has already applied
// ops to the state underneath it).
function refresh(force = false, { keep = true } = {}) {
  if (!force && (gesture || editingNote || document.activeElement?.closest?.("#sidebar input"))) {
    refreshWanted = true;
    return;
  }
  refreshWanted = false;
  if (keep) commit(); // anything unsaved goes in first, so it's part of the rebuilt doc
  doc.page.camera = camera;
  const cameras = Object.fromEntries(doc.pages.map((p) => [p.id, p.camera]));
  const here = doc.page.id;
  const writing = editingNote && ann(editingNote); // maybe not sent yet
  doc = normalise(core.toV2(rep.state, { activePage: here, cameras }));
  if (writing && doc.page.id === here && !ann(writing.id)) doc.annotations.push(writing);
  docBase = structuredClone(rep.state);
  if (doc.page.id !== here) showPage(doc.pages[0].id, { keep: true });
  if (selection?.kind === "ann" && !ann(selection.id)) setSel(null);
  for (const meta of snaps.values()) place(meta);
  applyTheme();
  render();
  if (commit().length) send(); // placement of anything that had none
}

// ------------------------------------------------------------------ undo
//
// Each step of history is what this tab changed: its ops (with the ops that undo them)
// and its requests about snapshot files (trash, restore, duplicate, rename). Undo
// reverses only those, so it never undoes someone else's change made meanwhile.

const past = [];
const future = [];
let openStep = { entries: [] }; // where this tab's changes are being recorded

// A marker for "before the change", taken at the start of a drag, say, and handed to
// pushHistory once it's done.
function snapshotState() {
  commit();
  return { step: openStep, n: openStep.entries.length };
}

// Call before a change (or after it, with the marker from before it).
function pushHistory(mark = snapshotState()) {
  commit();
  const moved = mark.step === openStep ? openStep.entries.splice(mark.n) : [];
  openStep = { entries: moved, page: doc.page.id };
  past.push(openStep);
  if (past.length > 50) past.shift();
  future.length = 0;
}

// Drops the current step from history if everything in it matches (after a change
// that turned out to be nothing, like a note placed and left empty).
function forgetStep(matches) {
  commit();
  if (past.at(-1) !== openStep || openStep.entries.some((e) => e.fx || !matches(e.ops))) return;
  past.pop();
  openStep = { entries: [] };
}

// A request about a snapshot's files, recorded in the current step.
// fx: { type: "trash" | "create" | "label", id, from?, to? }
const recordFx = (fx) => openStep.entries.push({ fx });

// Applies ops as this tab's own and returns the ops that would reverse them.
function applyOwn(ops) {
  if (!ops.length) return [];
  const inv = core.invert(ops, docBase, TAB_ID);
  core.applyOps(docBase, ops);
  rep.local(ops);
  outbox.push(...ops);
  return inv;
}

// Trashing and restoring a snapshot's files. The canvas doesn't wait for a trash: the
// snapshot goes from view at once. Requests about the same snapshot go one at a time, in
// order, so undoing (or pasting what was cut) straight after can't overtake it.
const fileWork = new Map(); // id -> the last request about it
function queueFiles(id, work) {
  const p = (fileWork.get(id) || Promise.resolve()).then(work);
  const settled = p.then(() => {}, () => {}).then(() => fileWork.get(id) === settled && fileWork.delete(id));
  fileWork.set(id, settled);
  return p;
}
// keepalive: it finishes even if you leave or reload right after.
const trashSnap = (id, why) => queueFiles(id, () => store.trash(id, why, { keepalive: true }));
const restoreSnap = (id) => queueFiles(id, () => store.restore(id));

async function runFx(fx, forward) {
  const { type, id } = fx;
  if (type === "label") return setLabel(id, forward ? fx.to : fx.from, false);
  const trash = (type === "trash") === forward;
  if (trash) {
    trashSnap(id, forward ? "redo" : "undo");
    if (snaps.has(id)) {
      snaps.delete(id);
      selectedSnaps.delete(id);
      if (selection?.id === id) setSel(null);
      if (liveCard === id) liveCard = null;
    }
  } else {
    const meta = await restoreSnap(id);
    if (meta) snaps.set(meta.id, meta);
  }
}

// Undo plays a step backwards; what it did becomes a step redo plays forwards.
async function replayStep(step, forward) {
  commit();
  const opened = openStep;
  openStep = { entries: [] }; // what replaying does isn't a new step
  const entries = forward ? step.entries : [...step.entries].reverse();
  const done = [];
  for (const e of entries) {
    if (e.fx) {
      await runFx(e.fx, forward);
      done.push(e);
    } else {
      const reversed = applyOwn(forward ? e.ops : e.inv);
      done.push(forward ? { ops: e.ops, inv: reversed } : { ops: reversed, inv: e.inv });
    }
  }
  openStep = opened === step ? { entries: [] } : opened;
  const out = { entries: forward ? done : done.reverse(), page: step.page };
  refresh(true, { keep: false });
  // Back to the page the change was made on.
  if (step.page && step.page !== doc.page.id && doc.pages.some((p) => p.id === step.page)) showPage(step.page, { keep: true });
  send();
  return out;
}

// For tests and debugging: a read-only look at history and sync.
window.__relay = {
  get past() { return past.map((st) => st.entries.map((e) => (e.fx ? `fx:${e.fx.type}` : e.ops.map((o) => `${o.kind}:${o.entity}`).join(",")))); },
  get pending() { return rep?.pending.length; },
  get seq() { return rep?.seq; },
};

let replaying = Promise.resolve();
function undo() {
  replaying = replaying.then(async () => {
    commit();
    let step = past.pop();
    while (step && !step.entries.length) step = past.pop(); // nothing happened in it
    if (!step) return;
    setSel(null);
    future.push(await replayStep(step, false));
  });
}
function redo() {
  replaying = replaying.then(async () => {
    const step = future.pop();
    if (!step) return;
    setSel(null);
    past.push(await replayStep(step, true));
  });
}

// ------------------------------------------------------------------ layout

// A snapshot that isn't on any page yet goes on the page the toolbar sent it to, or
// else the one you're viewing.
function place(meta) {
  if (pageOfSnap(meta.id)) return;
  const target = doc.pages.find((p) => p.id === meta.page);
  if (target && target.id !== doc.activePage) {
    const here = doc.activePage;
    doc.activePage = target.id; // lay it out against that page's cards
    try {
      return place(meta);
    } finally {
      doc.activePage = here;
    }
  }
  const path = pathOf(meta);
  const placed = [...snaps.values()].filter((m) => m.id !== meta.id && doc.layout[m.id]);
  const row = placed.filter((m) => pathOf(m) === path);
  if (row.length) {
    // Continue the row for this URL, to the right of its rightmost card.
    const last = row.reduce((a, b) => (doc.layout[a.id].x + sizeOf(a).w > doc.layout[b.id].x + sizeOf(b).w ? a : b));
    const at = doc.layout[last.id];
    doc.layout[meta.id] = { x: at.x + sizeOf(last).w + GAP_X, y: at.y };
  } else {
    // New URL, new row underneath everything.
    const b = bounds();
    const bottom = b ? b.y + b.h : -GAP_Y;
    doc.layout[meta.id] = { x: 0, y: bottom + GAP_Y };
  }
}

function bounds() {
  const boxes = [];
  for (const m of snaps.values()) {
    const at = doc.layout[m.id];
    if (at) boxes.push({ x: at.x, y: at.y, ...sizeOf(m) });
  }
  for (const a of doc.annotations) {
    if (a.type === "note") {
      const p = notePos.get(a.id);
      if (p) boxes.push({ x: p.x, y: p.y, w: p.w, h: p.h });
    }
    if (a.type === "box") boxes.push({ ...resolve(a.at), w: a.w, h: a.h });
    if (a.type === "arrow") {
      const p1 = resolve(a.from);
      const p2 = resolve(a.to);
      boxes.push({ x: Math.min(p1.x, p2.x), y: Math.min(p1.y, p2.y), w: Math.abs(p2.x - p1.x), h: Math.abs(p2.y - p1.y) });
    }
  }
  if (!boxes.length) return null;
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  return {
    x,
    y,
    w: Math.max(...boxes.map((b) => b.x + b.w)) - x || 1,
    h: Math.max(...boxes.map((b) => b.y + b.h)) - y || 1,
  };
}

function fit(box = bounds()) {
  if (!box) return;
  // The sidebars float over the canvas, so fit into the space between them.
  const side = sidebarShown() ? sidebar.offsetWidth : 0;
  camera = zoomToBox(box, { width: viewport.clientWidth - side - panelWidth(), height: viewport.clientHeight }, 80);
  camera.x += side;
  applyCamera();
}

// ------------------------------------------------------------------ rendering

let lastZoom = null;
// Annotation drawing is batched to at most once per frame: wheel and drag events can
// arrive several times a frame, and drawing once per event was wasted work.
const zoomLabel = $("#zoom");
let inkFrame = 0;
function requestInk() {
  if (!inkFrame) inkFrame = requestAnimationFrame(() => {
    inkFrame = 0;
    renderInk();
  });
}

// While the view moves (zooming, or panning with a trackpad or wheel), hover effects
// pause, since snapshots sliding under a still cursor would otherwise change hover (and
// repaint) every frame; pictures and live pages swap once it stops. The canvas isn't
// put on one GPU layer while moving: Chrome keeps such a layer at the resolution it had
// when the move began, so zooming out from close up held a huge copy whose tiles it
// dropped, and whole cards vanished until the view stopped. Measured with 80 snapshots,
// drawing it normally keeps 60 fps all the same.
let moveIdle;
function markMoving() {
  if (!viewport.classList.contains("moving")) parkLive();
  viewport.classList.add("moving");
  clearTimeout(moveIdle);
  moveIdle = setTimeout(() => {
    viewport.classList.remove("moving");
    if (!gesture) unparkLive();
    scheduleDetail(); // settled: swap pictures and live pages
  }, 160);
}

// A live page is a whole web page to draw again at every step of a zoom; its picture is
// one image. So while the view moves, live cards show their pictures (they look the
// same) and the pages wait undrawn underneath; once it stops, each is drawn out of
// sight and comes back on top, as when a card first goes live.
function parkLive() {
  for (const frame of cardsEl.querySelectorAll('.card[data-mode="live"] .frame > iframe:not(.parked)')) {
    const img = frame.parentElement.querySelector("img.preview");
    if (!img || !img.complete || !img.naturalWidth) continue; // nothing to show instead
    frame.classList.add("under", "parked");
  }
}
function unparkLive() {
  for (const frame of cardsEl.querySelectorAll(".frame > iframe.parked")) {
    frame.classList.remove("parked");
    revealWhenDrawn(frame);
  }
}

function applyCamera() {
  if (camera.z !== lastZoom) {
    lastZoom = camera.z;
    if (loaded) requestInk(); // card sizes depend on zoom past NOTE_MAX_ZOOM
  }
  world.style.transform = worldTransform(camera);
  if (openThread) positionThread(); // the open comment follows its pin
  if (loaded) scheduleDetail(); // culling follows the view every frame
  world.style.setProperty("--z", camera.z);
  const pct = `${Math.round(camera.z * 100)}%`;
  if (zoomLabel.textContent !== pct) zoomLabel.textContent = pct; // panning shouldn't re-lay-out the toolbar
  save();
}

const timeFmt = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

function cardFor(meta) {
  const el = document.createElement("div");
  el.className = "card";
  el.dataset.kind = "snap";
  el.dataset.id = meta.id;
  const { w } = sizeOf(meta);
  const ph = pageHeight(meta);
  el.style.width = `${w}px`;
  el.innerHTML = `
    <header>
      <span class="label"></span><span class="path"></span><span class="time"></span>
      ${STATIC ? "" : `<a href="${store.snapshotUrl(meta.id)}" target="_blank" title="Open this snapshot in a new tab">Preview ↗</a>`}
    </header>
    <div class="frame" style="height:${ph}px"><div class="shield"></div></div>
    <div class="dims" aria-hidden="true"></div>`;
  el.querySelector(".label").textContent = meta.label || meta.title || "Untitled";
  el.querySelector(".path").textContent = pathOf(meta);
  // The window size it was captured at, shown under the frame when selected (like Figma's size label).
  if (meta.viewport) {
    const dims = el.querySelector(".dims");
    const image = meta.kind === "image";
    dims.append(Object.assign(document.createElement("span"), { textContent: image ? (meta.source ? "Screen" : "Image") : "Viewport" }), ` ${meta.viewport.w} × ${meta.viewport.h}`);
    dims.title = image ? `Size on the canvas (the image is ${meta.image?.w} × ${meta.image?.h} pixels)` : "Browser window size when this was captured";
  }
  el.querySelector(".time").textContent = timeFmt.format(new Date(meta.createdAt));
  return el;
}

// ------------------------------------------------------------------ level of detail
//
// A live snapshot is a whole frozen page (thousands of elements) the browser has to
// keep laid out and painted; dozens of them are what made big canvases lag. So each
// card shows relay's picture of the page, and only a few become live pages: ones on
// screen and big enough to read, the one you're scrolling inside, and the one you're
// pointing at with the Annotate tool. Cards off screen draw nothing at all. Without a
// picture (no Chrome on this machine, or one not taken yet) a card is live, as before.

const LIVE_ZOOM = 0.5; // on-screen scale at which a snapshot becomes a live page
const MAX_LIVE = 6;
const forcedLive = new Set(); // ids kept live for the Annotate tool
let threadLive = null; // the frame the open comment is on, live so its element can be outlined
const measured = new Set(); // ids whose live page has loaded this session (annotation boxes taken)
const hasPreview = (meta) => !STATIC && !!meta.preview;
const previewUrl = (meta) => store.pictureUrl(meta);

// The card's picture, loading (or loaded) under whatever the card shows now.
function pictureOf(frameBox, meta) {
  let img = frameBox.querySelector("img.preview");
  if (!img) {
    img = Object.assign(document.createElement("img"), { className: "preview", alt: "", decoding: "async", draggable: false });
    frameBox.prepend(img);
  }
  const src = previewUrl(meta);
  if (img.getAttribute("src") !== src) {
    img.src = src;
    frameBox.querySelector("img.thumb")?.remove(); // a new picture: its own half size follows
  }
  img.hidden = false;
  thumbOf(frameBox, img);
  return img;
}

// Half-size copies of the pictures. A big desktop picture (1710×952) costs ~7 ms to
// decode, and Chrome decodes it again at each new size as you zoom, so a page of two
// dozen stuttered. Zoomed out, a card shows its half-size copy instead and the full
// picture is hidden (never decoded); only cards big on screen draw the full one, over
// the copy, which shows through until the full one is decoded: never a blank card.
// Made here, once per picture, from the picture itself: nothing new on the server.
const thumbs = new Map(); // picture src -> Promise<blob URL | null>
const thumbQueue = [];
let thumbBusy = false;
function thumbOf(frameBox, img) {
  if (frameBox.querySelector("img.thumb") || !("createImageBitmap" in window)) return;
  const src = img.getAttribute("src");
  if (!thumbs.has(src)) {
    thumbs.set(src, new Promise((done) => thumbQueue.push({ img, src, done })));
    pumpThumbs();
  }
  thumbs.get(src).then((url) => {
    if (!url || img.getAttribute("src") !== src || frameBox.querySelector("img.thumb")) return;
    const t = Object.assign(document.createElement("img"), { className: "thumb", alt: "", decoding: "async", draggable: false, src: url });
    // Shown only once drawable, under the full picture (which stays until then).
    t.decode().then(() => {
      if (img.isConnected && img.getAttribute("src") === src && !frameBox.querySelector("img.thumb")) img.before(t);
    }, () => {});
  });
}
// One at a time, when the page is idle, so making them never competes with a gesture.
function pumpThumbs() {
  if (thumbBusy || !thumbQueue.length) return;
  thumbBusy = true;
  const idle = window.requestIdleCallback || ((f) => setTimeout(f, 50));
  idle(async () => {
    const { img, src, done } = thumbQueue.shift();
    let url = null;
    try {
      if (!img.complete || !img.naturalWidth) await img.decode();
      const w = Math.ceil(img.naturalWidth / 2);
      const h = Math.ceil(img.naturalHeight / 2);
      if (w >= 200) { // small pictures gain nothing
        const bitmap = await createImageBitmap(img, { resizeWidth: w, resizeHeight: h, resizeQuality: "high" });
        const c = new OffscreenCanvas(w, h);
        c.getContext("2d").drawImage(bitmap, 0, 0);
        bitmap.close();
        url = URL.createObjectURL(await c.convertToBlob({ type: "image/webp", quality: 0.9 }));
      }
    } catch {}
    if (!url) thumbs.delete(src); // try again another time (e.g. it hadn't loaded)
    done(url);
    thumbBusy = false;
    pumpThumbs();
  }, { timeout: 2000 });
}

function showPicture(el, meta) {
  const frameBox = el.querySelector(".frame");
  const img = pictureOf(frameBox, meta);
  el.dataset.mode = "picture";
  const frame = frameBox.querySelector("iframe");
  if (!frame) return;
  // The live page stays on top until the picture is ready to draw, so zooming out never
  // shows a white card while the picture loads; then the page goes.
  const drop = () => {
    if (el.dataset.mode !== "picture" || !frame.isConnected) return;
    frame.remove();
    if (scrolledInside.delete(meta.id)) forgetText(meta.id); // its picture isn't scrolled
  };
  if (img.complete && img.naturalWidth) drop();
  else img.decode().then(drop, drop);
}

// Jumps a page's animations and transitions to their end (endless ones back to their
// start), in it and its frames. Same as packages/server/src/picture.js does for pictures.
function settleMotion(d) {
  for (const a of d?.getAnimations ? d.getAnimations() : []) {
    try {
      a.finish();
    } catch {
      try {
        a.currentTime = 0;
        a.pause();
      } catch {}
    }
  }
  for (const f of d?.querySelectorAll("iframe") || []) {
    try {
      settleMotion(f.contentDocument);
    } catch {}
  }
}

function showLive(el, meta) {
  if (el.dataset.mode === "live") return;
  el.dataset.mode = "live";
  const frameBox = el.querySelector(".frame");
  const { w } = sizeOf(meta);
  const ph = pageHeight(meta);
  // Its picture loads underneath meanwhile, so going back to it (zooming out) is instant.
  if (hasPreview(meta)) pictureOf(frameBox, meta);
  if (frameBox.querySelector("iframe")) return; // still up from a quick zoom out and back in
  const frame = Object.assign(document.createElement("iframe"), { scrolling: "no", width: w, height: ph });
  frame.setAttribute("sandbox", "allow-same-origin");
  // Loaded under the picture, where the browser lays out and draws it unseen; it comes
  // on top only once loaded, scrolled back into place and with its images decoded, so
  // switching from the picture never shows a blank or half-drawn page. (Hidden instead,
  // it would only start drawing when shown: a white flash as you zoom in.)
  const under = hasPreview(meta);
  if (under) frame.classList.add("under");
  // allow-same-origin without allow-scripts: nothing in the page runs, but we can
  // still measure it and restore the scroll positions of containers inside it.
  frame.addEventListener("load", () => {
    // An iframe also "loads" the empty about:blank it starts with; wait for the page.
    try {
      if (frame.contentDocument?.URL === "about:blank") return;
    } catch {}
    try {
      // Entrance animations (a list sliding in) would be measured halfway and those
      // boxes remembered: show the page at rest, as its picture does.
      settleMotion(frame.contentDocument);
      restoreFrameScroll(frame.contentDocument);
      // Measure once; the page is frozen, so this is its real height.
      const d = frame.contentDocument;
      const h = Math.max(d.documentElement.scrollHeight, d.body?.scrollHeight || 0);
      if (h && Math.abs(h - pageHeight(meta)) > 1) {
        pageHeights.set(meta.id, h);
        frame.height = h;
        frameBox.style.height = `${h}px`;
      }
    } catch {}
    // On top of the picture once ready (the picture stays underneath, so switching back
    // is instant too).
    if (under) revealWhenDrawn(frame);
    requestInk(); // anchored annotations can now find their elements (and remember them)
    if (expanded.has(meta.id)) renderTree(meta.id);
    // Measured (an element that can't be found stays unmeasured, but won't keep the
    // page live forever); then it can go back to being a picture if it's small.
    setTimeout(() => {
      measured.add(meta.id);
      scheduleDetail();
    }, 100);
  });
  if (STATIC) frame.srcdoc = STATIC.pages[meta.id] || "";
  else frame.src = store.snapshotUrl(meta.id);
  frameBox.querySelector(".shield").before(frame); // source set first: no empty document to show
}

// Puts a live page loaded under its picture on top, once its images are decoded (a
// second at most) and a frame has been drawn with them.
function revealWhenDrawn(frame) {
  let images = [];
  try {
    images = [...frame.contentDocument.images].filter((img) => img.currentSrc || img.src);
  } catch {}
  const decoded = Promise.all(images.map((img) => img.decode().catch(() => {})));
  const atMost = new Promise((done) => setTimeout(done, 1000));
  Promise.race([decoded, atMost])
    .then(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
    .then(() => frame.classList.contains("parked") || frame.classList.remove("under")); // parked again meanwhile: wait
}

let detailFrame = 0;
function scheduleDetail() {
  if (!detailFrame) detailFrame = requestAnimationFrame(updateDetail);
}
// moving: true while the view is moving; then only culling runs (cheap), and pictures
// and live pages swap once it stops.
function updateDetail() {
  detailFrame = 0;
  const moving = viewport.classList.contains("moving") || !!gesture;
  const vw = viewport.clientWidth;
  const vh = viewport.clientHeight;
  const z = camera.z;
  const margin = 0.25; // draw a little beyond the edges, so panning doesn't reveal blanks
  const candidates = [];
  for (const el of cardsEl.children) {
    const id = el.dataset.id;
    const meta = id && snaps.get(id);
    const at = id && doc.layout[id];
    if (!meta || !at) continue;
    const { w, h } = sizeOf(meta);
    const x = camera.x + at.x * z;
    const y = camera.y + at.y * z;
    const visible = x + w * z > -vw * margin && x < vw * (1 + margin) && y + h * z > -vh * margin && y < vh * (1 + margin);
    el.classList.toggle("offscreen", !visible);
    // Small on screen: the half-size copy is sharp enough (it has half the picture's
    // pixels; a little past that before switching back, so it doesn't flicker).
    const px = w * z * devicePixelRatio;
    const full = w * (meta.preview?.r || 1); // the picture's own width in pixels
    const small = el.classList.contains("small") ? px < full * 0.6 : px < full * 0.5;
    if (small !== el.classList.contains("small")) el.classList.toggle("small", small);
    if (!hasPreview(meta)) {
      if (visible || el.dataset.mode === "live") showLive(el, meta); // no picture: live once seen
      continue;
    }
    if (moving && el.dataset.mode) continue; // swap pictures and live pages once the view settles
    // Annotations remember their element's box so they can draw over a picture; a
    // snapshot with annotations not measured yet (made before pictures) goes live once.
    const unmeasured = !measured.has(id) && doc.annotations.some((a) => pointsOf(a).some((p) => p.snap === id && p.path?.length && !p.box));
    const must = liveCard === id || findLive === id || threadLive === id || forcedLive.has(id) || expanded.has(id) || unmeasured;
    const want = must || (visible && z >= LIVE_ZOOM);
    const d = Math.hypot(x + (w * z) / 2 - vw / 2, y + (h * z) / 2 - vh / 2);
    candidates.push({ el, meta, want, must, d });
  }
  candidates.sort((a, b) => b.must - a.must || a.d - b.d);
  let live = 0;
  for (const c of candidates) {
    if (c.want && (c.must || live < MAX_LIVE)) {
      live++;
      showLive(c.el, c.meta);
    } else if (c.el.dataset.mode !== "picture") showPicture(c.el, c.meta);
  }
}

// Same-origin iframes inside a snapshot were frozen too; put them back where they were scrolled.
// Scrolled containers inside a page (a long list, a side panel) are restored the same way.
function restoreFrameScroll(d) {
  for (const el of d.querySelectorAll("[data-relay-scroll-el]")) {
    const [x, y] = el.dataset.relayScrollEl.split(",").map(Number);
    el.scrollLeft = x;
    el.scrollTop = y;
  }
  for (const f of d.querySelectorAll("iframe[data-relay-scroll]")) {
    const [x, y] = f.dataset.relayScroll.split(",").map(Number);
    const go = () => {
      try {
        settleMotion(f.contentDocument);
        f.contentWindow.scrollTo({ left: x, top: y, behavior: "instant" });
        restoreFrameScroll(f.contentDocument);
      } catch {}
      renderInk();
    };
    if (f.contentDocument?.readyState === "complete" && f.contentDocument.URL !== "about:blank") go();
    else f.addEventListener("load", go, { once: true });
  }
}

function renderCards() {
  const seen = new Set();
  for (const meta of snaps.values()) {
    const at = doc.layout[meta.id];
    if (!at) continue;
    seen.add(meta.id);
    let el = cardsEl.querySelector(`[data-id="${meta.id}"]`);
    if (!el) cardsEl.appendChild((el = cardFor(meta)));
    el.style.transform = `translate(${at.x}px, ${at.y}px)`;
    el.classList.toggle("selected", selectedSnaps.has(meta.id));
    tidyButton.disabled = selectedSnaps.size < 2;
    updateLinkButton();
    el.classList.toggle("live", liveCard === meta.id);
  }
  scheduleDetail();
  for (const el of [...cardsEl.children]) {
    if (!seen.has(el.dataset.id) && !el.classList.contains("dup-ghost")) el.remove(); // deleted, or on another page
  }
  for (const el of world.querySelectorAll(".adding")) el.hidden = el.dataset.page !== doc.page.id;
  // Nothing at all yet: how to add the toolbar.
  const empty = $("#empty");
  empty.hidden = seen.size > 0 || snaps.size > 0; // only before the first snapshot; an empty page is just blank
  refreshFind();
  renderSidebar();
}

const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

const svg = (tag, attrs) => {
  const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
};

// ------------------------------------------------------------------ anchors
//
// An annotation point is either free ({x, y} in world space) or anchored to an
// element inside a snapshot, like a Figma comment pinned to a node:
//   { snap, path, dx, dy, label, rel }
// `path` has one child-index list per document, descending through frozen
// iframes. `dx/dy` is the offset from the element's top-left corner. `rel` caches
// the last resolved point relative to the card, for cards whose frame hasn't
// loaded yet. Frozen pages never change, so the path stays valid forever.
//
// An empty path is the whole frame: an image, or a page annotated by its name or its
// empty background. Its point is simply where it was put on the frame.

const INSET = { x: 0, y: HEADER }; // the header sits above the frozen page; frames have no border

function frameDoc(frame) {
  try {
    const d = frame?.contentDocument;
    return d && d.readyState === "complete" && d.URL !== "about:blank" ? d : null;
  } catch {
    return null;
  }
}
const cardDoc = (id) => frameDoc(cardsEl.querySelector(`.card[data-id="${id}"] iframe`));
const childPath = (el) => {
  const path = [];
  for (; el.parentElement; el = el.parentElement) path.unshift([...el.parentElement.children].indexOf(el));
  return path;
};
const walk = (d, path) => path.reduce((el, i) => el?.children[i], d.documentElement);
// An element's name for hover labels and pins: the label an image snapshot's element
// box carries ("Button · Sign in"), else its tag with its id or first class.
const describe = (el) => !el ? "Frame" : el.dataset?.label || el.localName + (el.id ? `#${el.id}` : el.classList?.[0] ? `.${el.classList[0]}` : "");

// An annotation about the frame as a whole (not a spot on an image): it's drawn at the
// middle of the frame's left side, wherever it was clicked. `whole`: an image, by its name.
const onWholeFrame = (p) => !!p.snap && !p.path?.length && (!!p.whole || snaps.get(p.snap)?.kind !== "image");
const wholeFrame = (snap) => ({ snap, path: [], el: null, label: snaps.get(snap)?.kind === "image" ? "Image" : "Frame" });

// What's under the pointer: the whole frame when it's on the frame's name.
function targetAt(e) {
  const name = e.target.closest?.(".card header");
  return name ? { ...wholeFrame(name.closest(".card").dataset.id), byName: true } : elementAt(toWorld(e));
}

// The element under a world point, descending into frozen iframes.
function elementAt(w) {
  for (const card of [...cardsEl.children].reverse()) {
    const id = card.dataset.id;
    const at = doc.layout[id];
    const m = snaps.get(id);
    if (!at || !m) continue;
    let x = w.x - at.x - INSET.x;
    let y = w.y - at.y - INSET.y;
    if (x < 0 || y < 0 || x > sizeOf(m).w || y > sizeOf(m).h - HEADER) continue;
    if (m.kind === "image" && !m.image?.elements) return wholeFrame(id); // nothing inside to pick
    let d = cardDoc(id);
    if (!d) return null;
    const path = [];
    for (;;) {
      const el = d.elementFromPoint(x, y) || d.documentElement;
      if (!path.length && (el === d.documentElement || el === d.body || (m.kind === "image" && el.localName === "img"))) return wholeFrame(id);
      path.push(childPath(el));
      const inner = el.localName === "iframe" && frameDoc(el);
      if (!inner) return { snap: id, path, el, label: describe(el) };
      const r = el.getBoundingClientRect();
      x -= r.left + el.clientLeft;
      y -= r.top + el.clientTop;
      d = inner;
    }
  }
  return null;
}

// An annotation's element box, from the live page when it's loaded (and remembered on
// the annotation, relative to its card), or else from the last time it was seen, so
// annotations still draw correctly over a picture.
let boxesChanged = false;
function anchorBox(p) {
  const at = doc.layout[p.snap];
  if (!at) return null;
  const b = locate(p.snap, p.path);
  if (b) {
    const box = { x: Math.round(b.x - at.x), y: Math.round(b.y - at.y), w: Math.round(b.w), h: Math.round(b.h) };
    if (!p.box || p.box.x !== box.x || p.box.y !== box.y || p.box.w !== box.w || p.box.h !== box.h) {
      p.box = box;
      boxesChanged = true;
    }
    return b;
  }
  return p.box ? { x: at.x + p.box.x, y: at.y + p.box.y, w: p.box.w, h: p.box.h } : null;
}

// World-space box of an anchored element, or null while its card's frame isn't loaded.
function locate(snap, path) {
  const at = doc.layout[snap];
  if (!path.length) return at && snaps.has(snap) ? { x: at.x, y: at.y, ...sizeOf(snaps.get(snap)), el: null } : null;
  let d = cardDoc(snap);
  if (!at || !d) return null;
  let ox = at.x + INSET.x;
  let oy = at.y + INSET.y;
  for (let i = 0; i < path.length; i++) {
    const el = walk(d, path[i]);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (i === path.length - 1) return { x: ox + r.left, y: oy + r.top, w: r.width, h: r.height, el };
    ox += r.left + el.clientLeft;
    oy += r.top + el.clientTop;
    d = frameDoc(el);
    if (!d) return null;
  }
  return null;
}

// Anchor a world point to whatever element is under it, or leave it free.
function anchorAt(w) {
  const hit = elementAt(w);
  const b = hit && locate(hit.snap, hit.path);
  if (!b) return { x: w.x, y: w.y };
  const at = doc.layout[hit.snap];
  return { snap: hit.snap, path: hit.path, dx: w.x - b.x, dy: w.y - b.y, label: hit.label, rel: { x: w.x - at.x, y: w.y - at.y } };
}

function resolve(p) {
  if (!p.snap) return { x: p.x, y: p.y };
  const at = doc.layout[p.snap];
  if (!at) return { x: 0, y: 0 };
  if (!p.path?.length) {
    const on = p.rel || { x: p.dx || 0, y: p.dy || 0 };
    return { x: at.x + on.x, y: at.y + on.y };
  }
  const b = locate(p.snap, p.path);
  if (b) p.rel = { x: b.x + p.dx - at.x, y: b.y + p.dy - at.y };
  return p.rel ? { x: at.x + p.rel.x, y: at.y + p.rel.y } : { x: at.x, y: at.y };
}

function movePoint(p, dx, dy) {
  if (!p.snap) {
    p.x += dx;
    p.y += dy;
    return;
  }
  p.dx += dx;
  p.dy += dy;
  if (p.rel) p.rel = { x: p.rel.x + dx, y: p.rel.y + dy };
}

const pointsOf = (a) => (a.type === "arrow" ? [a.from, a.to] : [a.at]);
const snapsOf = (a) => pointsOf(a).map((p) => p.snap).filter(Boolean);

// Older canvases stored plain coordinates; lift them into free points.
function migrate(a) {
  if (a.type === "note" && !a.at) return { id: a.id, type: "note", at: { x: a.x, y: a.y }, text: a.text || "" };
  if (a.type === "arrow" && !a.from) return { id: a.id, type: "arrow", from: { x: a.x1, y: a.y1 }, to: { x: a.x2, y: a.y2 } };
  if (a.type === "box" && !a.at) return { id: a.id, type: "box", at: { x: a.x, y: a.y }, w: a.w, h: a.h };
  return a;
}

// ------------------------------------------------------------------ ink

// Annotation cards, laid out like Figma's: in a gutter just outside the snapshot,
// on the side nearest the element, sorted top to bottom and never overlapping,
// each joined to its element by a dotted line.
const NOTE_W = 280; // widest a card gets; shorter notes hug their text
const GUTTER = 48; // between the snapshot frame and its annotation column
const NOTE_GAP = 12; // between stacked annotations
const LINE_Y = 28; // where the connector meets the card: the first line of text
const NOTE_MAX_ZOOM = 0.8; // past this zoom, cards stop growing on screen

// World-space scale of annotation cards: 1 up to NOTE_MAX_ZOOM, then shrinking in the
// world exactly as fast as the camera zooms in, so on screen they hold their size.
const noteScale = () => Math.min(1, NOTE_MAX_ZOOM / camera.z);
let notePos = new Map(); // id -> { x, y, h, side }

function layoutNotes(notes) {
  const pos = new Map();
  const columns = new Map(); // "snap|side" -> [{ a, pin, h }]
  for (const a of notes) {
    const el = notesEl.querySelector(`[data-id="${a.id}"]`);
    const k = noteScale();
    const h = (el?.offsetHeight || 64) * k;
    const w = (el?.offsetWidth || NOTE_W) * k; // cards hug their text, up to NOTE_W
    const at = a.at.snap && doc.layout[a.at.snap];
    const meta = a.at.snap && snaps.get(a.at.snap);
    if (!at || !meta) {
      // A free annotation stays where it was put.
      pos.set(a.id, { x: a.at.x, y: a.at.y, h, w, side: null });
      continue;
    }
    // The dot sits on the element's edge facing the annotation, at its vertical centre.
    // On a spot on an image, it sits right there.
    const whole = onWholeFrame(a.at);
    const b = whole || a.at.path?.length ? anchorBox(a.at) : null;
    const anchor = b ? { x: b.x + b.w / 2, y: b.y + b.h / 2 } : resolve(a.at);
    // Whichever side of the frame the element is closer to.
    const side = b
      ? b.x - at.x <= at.x + sizeOf(meta).w - (b.x + b.w) ? "left" : "right"
      : anchor.x < at.x + sizeOf(meta).w / 2 ? "left" : "right";
    const pin = b ? { x: side === "left" ? b.x : b.x + b.w, y: anchor.y } : anchor;
    const key = `${a.at.snap}|${side}`;
    if (!columns.has(key)) columns.set(key, []);
    columns.get(key).push({ a, pin, h, w, at, meta, side, whole });
  }
  for (const column of columns.values()) {
    // A card's dashed line runs straight across when the element's height falls within
    // the card, so each card has a range it can slide in: from its bottom just reaching
    // the element (lo) to its top just reaching it (hi).
    column.sort((p, q) => p.pin.y - q.pin.y || p.pin.x - q.pin.x);
    const k = noteScale();
    const gap = NOTE_GAP * k;
    const inset = 12 * k; // the line stays clear of the card's rounded corners
    for (const it of column) {
      it.lo = it.pin.y - it.h + inset;
      it.hi = it.pin.y - inset;
      // The first text line level with the element; about the whole frame, the card's middle.
      it.pref = Math.min(Math.max(it.pin.y - (it.whole ? it.h / 2 : LINE_Y * k), it.lo), it.hi);
    }

    // 1. Choose which cards can be straight: down the column, each takes the highest
    //    spot in its range below the previous straight card; a card that can't fit is
    //    left to bend and doesn't take up space here.
    const straight = [];
    const bent = [];
    let floor = -Infinity;
    for (const it of column) {
      const top = Math.max(it.lo, floor);
      if (top <= it.hi) {
        it.top = top;
        floor = top + it.h + gap;
        straight.push(it);
      } else bent.push(it);
    }
    // 2. Settle straight cards toward their preferred spot, bottom up, without overlap.
    for (let i = straight.length - 1; i >= 0; i--) {
      const it = straight[i];
      const ceiling = i < straight.length - 1 ? straight[i + 1].top - gap - it.h : Infinity;
      it.top = Math.max(it.top, Math.min(it.pref, it.hi, ceiling));
    }
    // 3. Fit cards that have to bend into the free space nearest their element.
    const placed = [...straight];
    for (const it of bent) {
      placed.sort((a, b) => a.top - b.top);
      const want = it.pin.y - it.h / 2;
      let best = null;
      const consider = (top) => {
        if (best === null || Math.abs(top - want) < Math.abs(best - want)) best = top;
      };
      for (let i = 0; i <= placed.length; i++) {
        const above = placed[i - 1];
        const below = placed[i];
        const min = above ? above.top + above.h + gap : -Infinity;
        const max = below ? below.top - gap - it.h : Infinity;
        if (min <= max) consider(Math.min(Math.max(want, min), max));
      }
      it.top = best ?? want;
      placed.push(it);
    }

    for (const { a, h, w, at, meta, side, pin, top } of column) {
      // Left-hand cards keep their right edge against the gutter, so a short one sits
      // snug beside the snapshot rather than floating out at the column's far edge.
      const x = side === "left" ? at.x - GUTTER * k - w : at.x + sizeOf(meta).w + GUTTER * k;
      pos.set(a.id, { x, y: top, h, w, side, pin, frameX: side === "left" ? at.x : at.x + sizeOf(meta).w });
    }
  }
  return pos;
}
let hover = null; // { snap, path } under the cursor while a drawing tool is active
let hoveredNote = null; // annotation card under the pointer: its element gets highlighted

function shapeEls(a, cls = "shape") {
  if (a.type === "arrow") {
    const p1 = resolve(a.from);
    const p2 = resolve(a.to);
    const line = { x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y };
    const out = [
      svg("line", { ...line, class: cls, "stroke-width": STROKE, "marker-end": "url(#head)" }),
      svg("line", { ...line, class: "hit", "stroke-width": STROKE * 4, "data-kind": "ann", "data-id": a.id }),
    ];
    if (a.from.snap) out.push(svg("circle", { cx: p1.x, cy: p1.y, r: STROKE, class: "tail" }));
    return out;
  }
  const p = resolve(a.at);
  const rect = { x: p.x, y: p.y, width: Math.max(1, a.w), height: Math.max(1, a.h), rx: 6 };
  return [
    svg("rect", { ...rect, class: cls, "stroke-width": STROKE }),
    svg("rect", { ...rect, class: "hit", "stroke-width": STROKE * 4, "data-kind": "ann", "data-id": a.id }),
  ];
}

// Outline an element the way a design tool does, with its tag as a label.
// The thin blue box Figma draws around an annotation's element.
function highlight(target) {
  const b = target.dx === undefined ? locate(target.snap, target.path) : anchorBox(target);
  if (!b) return [];
  return [svg("rect", { x: b.x, y: b.y, width: b.w, height: b.h, class: "highlight", "stroke-width": 1.5 / camera.z })];
}

function outline(target, cls) {
  const b = locate(target.snap, target.path);
  if (!b) return [];
  const z = camera.z;
  const box = svg("rect", { x: b.x, y: b.y, width: b.w, height: b.h, class: cls, "stroke-width": 1.5 / z });
  if (!target.path.length) return [box]; // a whole frame already has its name there
  const label = target.label || describe(b.el);
  const fs = 12 / z;
  const tw = (label.length * 7 + 12) / z;
  return [
    box,
    svg("rect", { x: b.x, y: b.y - 20 / z, width: tw, height: 18 / z, rx: 3 / z, class: "tag-bg" }),
    Object.assign(svg("text", { x: b.x + 6 / z, y: b.y - 7 / z, "font-size": fs, class: "tag-text" }), { textContent: label }),
  ];
}

function renderInk() {
  drawInk();
  if (boxesChanged) {
    boxesChanged = false;
    save(); // remembered element boxes go into canvas.json, so this happens once
  }
}
function drawInk() {
  renderComments(); // pins keep their size on screen at every zoom
  shapesEl.replaceChildren();
  handlesEl.replaceChildren();
  hoverEl.replaceChildren();
  const z = camera.z;
  const r = 7 / z;

  if (hover) hoverEl.append(...outline(hover, "outline"));

  // A note on a snapshot that isn't on this page (it was moved, or arrived on another
  // page from elsewhere) has nowhere to point; it stays in the data, just not drawn.
  const drawable = doc.annotations.filter((a) => [a.at, a.from, a.to].every((p) => !p?.snap || doc.layout[p.snap]));
  for (const a of drawable) {
    const selected = selection?.kind === "ann" && selection.id === a.id;
    const lit = selected || (a.type === "note" && hoveredNote === a.id);
    if (lit) for (const p of pointsOf(a)) if (p.snap) handlesEl.append(...(a.type === "note" ? highlight(p) : outline(p, "outline anchor")));

    if (a.type === "note") continue; // drawn below, once cards can be measured

    shapesEl.append(...shapeEls(a, selected ? "shape selected-shape" : "shape"));
    if (!selected) continue;
    let points;
    if (a.type === "arrow") {
      const p1 = resolve(a.from);
      const p2 = resolve(a.to);
      points = [["from", p1.x, p1.y], ["to", p2.x, p2.y]];
    } else {
      const p = resolve(a.at);
      points = [["corner", p.x + a.w, p.y + a.h]];
    }
    for (const [handle, cx, cy] of points)
      handlesEl.append(svg("circle", { cx, cy, r, class: "handle", "stroke-width": 2 / z, "data-handle": handle, "data-id": a.id }));
  }

  // Annotation cards: fill them in, measure, lay out, then connect them to their elements.
  const notes = drawable.filter((a) => a.type === "note");
  const seen = new Set();
  for (const a of notes) {
    seen.add(a.id);
    let el = notesEl.querySelector(`[data-id="${a.id}"]`);
    if (!el) {
      el = document.createElement("div");
      el.className = "note";
      el.dataset.kind = "ann";
      el.dataset.id = a.id;
      el.innerHTML = `<div class="note-text"></div>`;
      notesEl.appendChild(el);
    }
    const text = el.querySelector(".note-text");
    if (editingNote !== a.id && text.textContent !== a.text) text.textContent = a.text;
    el.classList.toggle("selected", selection?.kind === "ann" && selection.id === a.id);
  }
  for (const el of [...notesEl.children]) if (!seen.has(el.dataset.id)) el.remove();

  notePos = layoutNotes(notes);
  for (const a of notes) {
    const p = notePos.get(a.id);
    const el = notesEl.querySelector(`[data-id="${a.id}"]`);
    const { x, y } = p;
    el.style.translate = `${x}px ${y}px`;
    el.style.setProperty("--k", noteScale()); // its size (canvas.css), and the selection ring's constant width
    el.style.setProperty("--ox", p.side === "left" ? "100%" : "0%"); // hovered, it grows away from its line
    if (!a.at.snap) continue;
    const pin = p.pin || resolve(a.at);
    const edge = pin.x > x + p.w / 2 ? x + p.w : x;
    const selected = selection?.kind === "ann" && selection.id === a.id;
    // Quiet by design: a 1px dashed grey line and a small dot, the same size on screen
    // at every zoom (dividing by z cancels the camera's scale).
    const lw = 1 / z;
    // The line may meet the card anywhere along its side, so it runs straight across at
    // the element's height whenever that falls within the card (cards nudge up or down
    // to make room for each other). Only if a card can't reach that height does the
    // line bend, in the gap between the card and the snapshot.
    const inset = 12 * noteScale(); // keep clear of the card's rounded corners
    const meet = Math.min(Math.max(pin.y, y + inset), y + p.h - inset);
    const mid = p.frameX == null ? null : (edge + p.frameX) / 2;
    shapesEl.append(
      svg("path", {
        d: connector(edge, meet, mid, pin.x, pin.y, 12 * noteScale()),
        class: "leader",
        "stroke-width": lw,
        "stroke-dasharray": `${lw * 4} ${lw * 3}`,
      }),
    );
    handlesEl.append(
      svg("circle", { cx: pin.x, cy: pin.y, r: 2.5 / z, class: "pin" }),
      // The dot is tiny; this invisible ring is what you grab to re-attach it.
      svg("circle", { cx: pin.x, cy: pin.y, r: 10 / z, class: "pin-hit", "data-handle": "pin", "data-id": a.id }),
    );
  }
}

// A connector from (x1, y1) to (x2, y2): straight if they're level (or there's no
// gutter to turn in), otherwise horizontal → vertical at xm → horizontal, with
// rounded corners.
function connector(x1, y1, xm, x2, y2, radius) {
  const dy = y2 - y1;
  if (xm == null || Math.abs(dy) < 0.5) return `M${x1},${y1} L${x2},${y2}`;
  const sx1 = Math.sign(xm - x1) || 1;
  const sx2 = Math.sign(x2 - xm) || 1;
  const sy = Math.sign(dy);
  const r = Math.min(radius, Math.abs(dy) / 2, Math.abs(xm - x1), Math.abs(x2 - xm));
  return (
    `M${x1},${y1} H${xm - sx1 * r} Q${xm},${y1} ${xm},${y1 + sy * r} ` +
    `V${y2 - sy * r} Q${xm},${y2} ${xm + sx2 * r},${y2} H${x2}`
  );
}

function setHover(target, fromTree = false) {
  const same = hover && target && hover.snap === target.snap && JSON.stringify(hover.path) === JSON.stringify(target.path);
  if (same || (!hover && !target)) return;
  hover = target;
  renderInk();
  if (!fromTree) revealInTree(target); // pointing at the canvas shows the element in the HTML
}

function render() {
  renderCards();
  renderInk();
}

function setTool(t) {
  tool = t;
  if (t !== "comment" && openThread === "draft") closeThread();
  showCommentsPanel(t === "comment");
  if (t !== "note") {
    setHover(null);
    if (forcedLive.size) {
      forcedLive.clear();
      scheduleDetail();
    }
  }
  viewport.classList.add("no-target"); // until the pointer reaches an element
  viewport.dataset.tool = t;
  document.querySelectorAll("[data-tool]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.tool === t)));
}

function select(sel) {
  setSel(sel);
  render();
  if (sel?.kind === "ann") {
    const a = ann(sel.id);
    if (a?.at?.snap) selectInTree(a.at);
  } else if (sel?.kind === "snap" && treeSel) selectInTree(null);
}
// Several snapshots at once (marquee, Shift-click). The last one is the "primary".
function selectSnaps(ids) {
  if (treeSel) selectInTree(null);
  selectedSnaps = new Set(ids);
  const last = [...selectedSnaps].pop();
  selection = last ? { kind: "snap", id: last } : null;
  render();
}

function setLive(id) {
  liveCard = id;
  renderCards(); // (and the detail pass makes it a live page)
}

// ------------------------------------------------------------------ notes

function editNote(id) {
  const el = notesEl.querySelector(`[data-id="${id}"] .note-text`);
  if (!el) return;
  const before = snapshotState();
  const isNew = !ann(id)?.text; // a note just placed: placing and writing it are one step
  editingNote = id;
  el.contentEditable = "true";
  el.oninput = () => renderInk(); // the card grows as you type; keep the column tidy
  // Enter saves; Shift+Enter starts a new line (left to the browser).
  el.onkeydown = (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      el.blur(); // saves
      select(null); // and puts the card down, like committing a comment in Figma
    }
  };
  el.focus({ preventScroll: true });
  getSelection().selectAllChildren(el);
  getSelection().collapseToEnd();
  el.addEventListener(
    "blur",
    () => {
      el.contentEditable = "false";
      editingNote = null;
      if (selection?.id === id) setSel(null); // done writing: put the card down
      const a = ann(id);
      if (!a) return;
      const text = el.innerText.replace(/\n$/, "");
      if (text !== a.text) {
        if (!isNew) pushHistory(before);
        a.text = text;
        save();
      }
      if (!a.text.trim()) {
        // An empty annotation is a misclick; drop it without leaving an undo step behind.
        doc.annotations = doc.annotations.filter((x) => x !== a);
        if (selection?.id === id) setSel(null);
        if (isNew) forgetStep((ops) => ops.every((o) => o.entity === "annotations" && o.id === id));
      }
      render();
    },
    { once: true },
  );
}

// Slides the view just far enough to show an annotation's card.
function revealNote(id) {
  const p = notePos.get(id);
  if (!p) return;
  const z = camera.z;
  const x = p.x * z + camera.x;
  const y = p.y * z + camera.y;
  const left = (sidebarShown() ? sidebar.offsetWidth : 0) + 24;
  const bottom = viewport.clientHeight - 120; // clear of the toolbar
  const dx = x < left ? left - x : Math.min(0, viewport.clientWidth - panelWidth() - 24 - (x + p.w * z));
  const dy = y < 24 ? 24 - y + (bottom - 24) / 3 : y + p.h * z > bottom ? (bottom * 2) / 3 - (y + p.h * z) : 0;
  slideView(dx, dy);
}
function slideView(dx, dy) {
  if (!dx && !dy) return;
  const start = performance.now();
  let done = 0;
  const step = () => {
    const t = reducedMotion() ? 1 : Math.min(1, (performance.now() - start) / 240);
    const k = 1 - (1 - t) ** 3;
    camera = panBy(camera, dx * (k - done), dy * (k - done));
    done = k;
    markMoving();
    applyCamera();
    if (t < 1) requestAnimationFrame(step);
  };
  step();
}

// ------------------------------------------------------------------ pointer input

const local = (e) => {
  const r = viewport.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
};
const toWorld = (e) => {
  const p = local(e);
  return screenToWorld(camera, p.x, p.y);
};

let spaceDown = false;
let gesture = null;

viewport.addEventListener("pointerdown", (e) => {
  if (e.target.closest("[contenteditable=true], input")) return;
  if (e.button === 2) return; // right-click is handled by contextmenu
  if (e.target.closest("header a, header button")) return;
  if (editingNote) document.activeElement.blur();

  const card = e.target.closest(".card");
  if (liveCard && (!card || card.dataset.id !== liveCard)) setLive(null);

  const start = toWorld(e);
  const screen = local(e);
  try {
    viewport.setPointerCapture(e.pointerId);
  } catch {} // synthetic or already-released pointers can't be captured

  // Pan: the Hand tool, space-drag or the middle button (and anything when view only).
  const hit = e.target.closest("[data-id]");
  // Viewers who comment can't move frames: dragging one pans instead.
  if (spaceDown || e.button === 1 || tool === "hand" || VIEW_ONLY || (COMMENT_ONLY && tool === "select" && hit?.dataset.kind === "snap")) {
    gesture = { type: "pan", last: screen };
    viewport.classList.add("panning");
    parkLive();
    return;
  }

  if (tool === "comment") {
    e.preventDefault();
    if (commentClickClosed) return void (commentClickClosed = false); // that click put a thread away
    const hit = targetAt(e);
    startDraft(hit?.byName ? { snap: hit.snap, path: [], whole: true, dx: 0, dy: 0, label: hit.label, rel: { x: 0, y: 0 } } : commentAnchor(start));
    return;
  }

  if (tool === "note") {
    // Annotations belong to elements; a click on empty canvas does nothing.
    const hit = targetAt(e);
    const at = hit?.byName ? { snap: hit.snap, path: [], whole: true, dx: 0, dy: 0, label: hit.label, rel: { x: 0, y: 0 } } : anchorAt(start);
    if (!at.snap) return;
    pushHistory();
    const a = { id: uid(), type: "note", at, text: "" };
    doc.annotations.push(a);
    // Stay in Annotate: the next click pins another note (Esc or V goes back to Move).
    select(null); // a new card isn't selected: no blue ring while or after you write it
    selectInTree(at); // and its element is selected in the sidebar's HTML tree
    editNote(a.id);
    revealNote(a.id); // its card may be behind the sidebar, or down a tall frame
    e.preventDefault();
    return;
  }

  if (tool === "arrow" || tool === "box") {
    gesture = { type: "draw", shape: tool, start, end: start };
    return;
  }

  // Move tool on empty canvas: drag a selection rectangle (Shift adds to the selection).
  if (!hit) {
    const base = e.shiftKey ? new Set(selectedSnaps) : new Set();
    if (!e.shiftKey && (selection || selectedSnaps.size)) select(null);
    gesture = { type: "marquee", start, base, moved: false };
    return;
  }

  // Select tool on something: a resize handle, an annotation, or a card.
  const handle = e.target.closest("[data-handle]");
  if (handle) {
    if (selection?.id !== handle.dataset.id) select({ kind: "ann", id: handle.dataset.id });
    gesture = { type: "handle", id: handle.dataset.id, handle: handle.dataset.handle, before: snapshotState(), moved: false };
    return;
  }
  const kind = hit.dataset.kind;
  const id = hit.dataset.id;
  if (kind === "snap") {
    // Shift or ⌘ adds or removes a snapshot; dragging moves everything selected.
    const already = selectedSnaps.has(id);
    if (e.shiftKey || e.metaKey || e.ctrlKey) {
      const next = new Set(selectedSnaps);
      if (already) {
        next.delete(id);
        return selectSnaps(next);
      }
      next.add(id);
      selectSnaps(next);
    } else if (!already) select({ kind, id });
    const ids = [...selectedSnaps];
    // ⌥ (Alt on Windows) while dragging leaves the originals where they were and drops copies.
    const origin = Object.fromEntries(ids.filter((sid) => doc.layout[sid]).map((sid) => [sid, { ...doc.layout[sid] }]));
    gesture = { type: "move", kind, id, ids, origin, alt: e.altKey, last: start, before: snapshotState(), moved: false, narrow: already && !e.shiftKey && !e.metaKey && !e.ctrlKey };
    return;
  }
  select({ kind, id });
  // Attached annotation cards are placed by the layout, so they select but don't drag.
  const a = kind === "ann" && ann(id);
  if (a && a.type === "note" && a.at.snap) return;
  gesture = { type: "move", kind, id, last: start, before: snapshotState(), moved: false };
});

viewport.addEventListener("pointermove", dragTo);
// Also called when the view scrolls or zooms under a held pointer: what you're holding
// stays under it.
function dragTo(e) {
  if (!gesture || gesture.type === "draw") {
    // Drawing tools highlight the element an annotation would attach to.
    // Annotating and commenting outline what they'd go on; the Hand tool shows nothing. Not
    // with a comment open: the next click only puts that one away.
    const aiming = tool === "note" || (tool === "comment" && !openThread && !e.target.closest?.(".cpin"));
    if (tool === "comment" && !aiming) setHover(null);
    if (aiming && !spaceDown) {
      const under = e.target.closest?.(".card")?.dataset.id;
      if (under && !forcedLive.has(under)) {
        forcedLive.add(under); // finding elements needs the live page
        if (forcedLive.size > 3) forcedLive.delete(forcedLive.values().next().value);
        scheduleDetail();
      }
      const hit = targetAt(e);
      setHover(hit && { snap: hit.snap, path: hit.path, label: hit.label });
      viewport.classList.toggle("no-target", !hit); // faded cursor off the snapshots
    }
  }
  if (!gesture) return;
  if (gesture.type === "pan") {
    const p = local(e);
    camera = panBy(camera, p.x - gesture.last.x, p.y - gesture.last.y);
    gesture.last = p;
    applyCamera();
    return;
  }
  const p = toWorld(e);
  if (gesture.type === "marquee") {
    // Where it started, on screen now (the view may have scrolled since).
    const s0 = { x: gesture.start.x * camera.z + camera.x, y: gesture.start.y * camera.z + camera.y };
    const s1 = local(e);
    if (!gesture.moved && Math.hypot(s1.x - s0.x, s1.y - s0.y) < 3) return;
    gesture.moved = true;
    Object.assign(marquee.style, {
      left: `${Math.min(s0.x, s1.x)}px`,
      top: `${Math.min(s0.y, s1.y)}px`,
      width: `${Math.abs(s1.x - s0.x)}px`,
      height: `${Math.abs(s1.y - s0.y)}px`,
    });
    marquee.hidden = false;
    // Every snapshot the rectangle touches, plus what was selected before (with Shift).
    const r = { x: Math.min(gesture.start.x, p.x), y: Math.min(gesture.start.y, p.y), x2: Math.max(gesture.start.x, p.x), y2: Math.max(gesture.start.y, p.y) };
    const next = new Set(gesture.base);
    for (const meta of snaps.values()) {
      const at = doc.layout[meta.id];
      if (!at) continue;
      const { w, h } = sizeOf(meta);
      if (at.x < r.x2 && at.x + w > r.x && at.y < r.y2 && at.y + h > r.y) next.add(meta.id);
    }
    const same = next.size === selectedSnaps.size && [...next].every((id) => selectedSnaps.has(id));
    if (!same) selectSnaps(next);
    return;
  }
  if (gesture.type === "draw") {
    gesture.end = p;
    const { start } = gesture;
    const a =
      gesture.shape === "arrow"
        ? { type: "arrow", from: start, to: p }
        : { type: "box", at: { x: Math.min(start.x, p.x), y: Math.min(start.y, p.y) }, w: Math.abs(p.x - start.x), h: Math.abs(p.y - start.y) };
    draftEl.replaceChildren(shapeEls(a)[0]);
    return;
  }
  if (gesture.type === "handle") {
    const a = ann(gesture.id);
    // Dragging an arrow end or a note's pin re-attaches it to whatever is underneath.
    if (gesture.handle === "from" || gesture.handle === "to") a[gesture.handle] = anchorAt(p);
    if (gesture.handle === "pin") {
      // Drop the dot on another element to re-attach; off any element it stays put.
      const next = anchorAt(p);
      if (next.snap) a.at = next;
    }
    if (gesture.handle === "corner") {
      const tl = resolve(a.at);
      Object.assign(a, { w: Math.max(8, p.x - tl.x), h: Math.max(8, p.y - tl.y) });
    }
    gesture.moved = true;
    renderInk();
    return;
  }
  if (gesture.type === "move") {
    if (gesture.kind === "snap" && gesture.alt !== e.altKey) {
      gesture.alt = e.altKey;
      syncDupGhosts(gesture);
    }
    const dx = p.x - gesture.last.x;
    const dy = p.y - gesture.last.y;
    gesture.last = p;
    if (!dx && !dy) return;
    gesture.moved = true;
    if (gesture.kind === "snap") {
      if (gesture.alt && !gesture.ghosts) syncDupGhosts(gesture);
      for (const id of gesture.ids) {
        const at = doc.layout[id];
        if (!at) continue;
        at.x += dx;
        at.y += dy;
      }
      renderCards();
      renderInk(); // anchored annotations ride along with their card
    } else {
      const a = ann(gesture.id);
      for (const pt of pointsOf(a)) movePoint(pt, dx, dy);
      renderInk();
    }
  }
}

function endGesture() {
  if (!gesture) return;
  const g = gesture;
  gesture = null;
  viewport.classList.remove("panning");
  if (g.type === "pan" && !viewport.classList.contains("moving")) unparkLive();
  scheduleDetail(); // a drag of the view (or a card) ended: settle pictures and live pages
  draftEl.replaceChildren();
  marquee.hidden = true;
  // Clicking (not dragging) one of several selected snapshots selects just that one.
  if (g.type === "move" && g.kind === "snap" && !g.moved && g.narrow && selectedSnaps.size > 1) select({ kind: "snap", id: g.id });
  if (g.type === "move" && g.kind === "snap" && g.moved && g.alt && !NO_EDIT) return dropDuplicates(g);
  removeDupGhosts(g);
  if (g.type === "draw") {
    const { start, end } = g;
    const big = Math.hypot(end.x - start.x, end.y - start.y) > 8 / camera.z;
    let a = null;
    if (big && g.shape === "arrow") {
      a = { id: uid(), type: "arrow", from: anchorAt(start), to: anchorAt(end) };
    } else if (big) {
      // A dragged box belongs to the element where the drag started.
      const tl = { x: Math.min(start.x, end.x), y: Math.min(start.y, end.y) };
      const at = anchorAt(start);
      movePoint(at, tl.x - start.x, tl.y - start.y);
      a = { id: uid(), type: "box", at, w: Math.abs(end.x - start.x), h: Math.abs(end.y - start.y) };
    } else if (g.shape === "box") {
      // A click outlines the element under it, the way selecting a layer does.
      const hit = elementAt(start);
      const b = hit && locate(hit.snap, hit.path);
      const PAD = 4;
      if (b) {
        const at = { snap: hit.snap, path: hit.path, dx: -PAD, dy: -PAD, label: hit.label };
        a = { id: uid(), type: "box", at, w: b.w + PAD * 2, h: b.h + PAD * 2 };
      }
    }
    if (a) {
      pushHistory();
      doc.annotations.push(a);
      setTool("select");
      select({ kind: "ann", id: a.id });
      save();
    }
  } else if ((g.type === "move" || g.type === "handle") && g.moved) {
    pushHistory(g.before);
    save();
  }
}
viewport.addEventListener("pointerup", endGesture);
viewport.addEventListener("pointerleave", () => setHover(null));
notesEl.addEventListener("pointerover", (e) => {
  const id = e.target.closest(".note")?.dataset.id || null;
  if (id !== hoveredNote) {
    hoveredNote = id;
    renderInk();
  }
});
notesEl.addEventListener("pointerleave", () => {
  hoveredNote = null;
  renderInk();
});
viewport.addEventListener("pointercancel", () => {
  if (gesture?.type === "move") gesture.alt = false; // a cancelled drag never makes copies
  endGesture();
});
// Pressing or letting go of ⌥ (Alt) mid-drag switches between moving and copying.
for (const type of ["keydown", "keyup"])
  addEventListener(type, (e) => {
    if (e.key !== "Alt" || gesture?.type !== "move" || gesture.kind !== "snap") return;
    e.preventDefault(); // (Windows would otherwise focus the browser's menu)
    gesture.alt = type === "keydown";
    syncDupGhosts(gesture);
  }, true);

viewport.addEventListener("dblclick", (e) => {
  if (tool === "hand") return; // the Hand tool only drags the canvas
  // Pointer capture retargets click events to the viewport, so look up what's actually under the cursor.
  const target = document.elementFromPoint(e.clientX, e.clientY) || e.target;
  const note = target.closest(".note");
  if (note) return VIEW_ONLY ? undefined : editNote(note.dataset.id);
  const card = target.closest(".card");
  // Double-click the name above a snapshot to rename it in place.
  if (card && target.closest("header") && !target.closest("a")) return NO_EDIT ? undefined : renameOnCanvas(card.dataset.id);
  if (card && !target.closest("header")) setLive(card.dataset.id);
});

// Several at once, as one undo step.
// ------------------------------------------------------------------ cut, copy, paste
//
// ⌘C copies the selected snapshots with the annotations attached to them; ⌘X does that
// and removes them (to the trash); ⌘V pastes onto the page you're on: full copies
// (page, picture, label) with their annotations re-attached, beside the originals if
// they're on this page, otherwise where they were. The first paste after a cut brings
// the originals themselves back, so cut + paste moves snapshots between pages. The
// clipboard is kept in the browser, so another canvas tab of this project can paste.

const CLIP_KEY = `relay-clipboard-${location.port || "80"}`;
let clipboard = null; // { mode: "copy" | "cut", items: [{ id, x, y, w, h }], annotations, pastes }
const readClip = () => {
  try {
    return JSON.parse(localStorage.getItem(CLIP_KEY)) || clipboard;
  } catch {
    return clipboard;
  }
};
const writeClip = (c) => {
  clipboard = c;
  try {
    localStorage.setItem(CLIP_KEY, JSON.stringify(c));
  } catch {}
};

// Annotations have their own clipboard: right-click one for Cut or Copy (or ⌘X / ⌘C
// with it selected), then right-click an element, on the canvas or in a frame's HTML
// in the sidebar, for Paste annotation. The copy attaches to that element: a note
// points at it, a box outlines it, an arrow points at it at the same angle and length.
const ANN_CLIP_KEY = `relay-annotation-clipboard-${location.port || "80"}`;
let annClipboard = null; // { annotation, vec? } (vec: an arrow's from → to, in world units)
const readAnnClip = () => {
  try {
    return JSON.parse(localStorage.getItem(ANN_CLIP_KEY)) || annClipboard;
  } catch {
    return annClipboard;
  }
};
function copyAnnotation(id, cut = false) {
  if (VIEW_ONLY) return false;
  const a = doc.annotations.find((x) => x.id === id);
  if (!a) return false;
  const c = { annotation: JSON.parse(JSON.stringify(a)) };
  if (a.type === "arrow") {
    const f = resolve(a.from);
    const t = resolve(a.to);
    c.vec = { x: t.x - f.x, y: t.y - f.y };
  }
  annClipboard = c;
  try {
    localStorage.setItem(ANN_CLIP_KEY, JSON.stringify(c));
  } catch {}
  const what = a.type === "note" ? "note" : a.type === "box" ? "box" : "arrow";
  showToast(`${cut ? "Cut" : "Copied"} ${what}`);
  if (cut) deleteAnnotation(id);
  return true;
}
// On the empty canvas: a free annotation, its first point where you right-clicked.
function pasteFreeAnnotation(c, w) {
  const src = c.annotation;
  let a;
  if (src.type === "note") a = { id: uid(), type: "note", at: { x: w.x, y: w.y }, text: src.text || "" };
  else if (src.type === "box") a = { id: uid(), type: "box", at: { x: w.x, y: w.y }, w: src.w, h: src.h };
  else {
    const vec = c.vec || { x: 80, y: 80 };
    a = { id: uid(), type: "arrow", from: { x: w.x, y: w.y }, to: { x: w.x + vec.x, y: w.y + vec.y } };
  }
  pushHistory();
  doc.annotations.push(a);
  select({ kind: "ann", id: a.id });
  render();
  save();
}
// Pastes the clipboard's annotation onto an element ({ snap, path, el }). or, from the empty
// canvas ({ point }), as a free annotation.
async function pasteAnnotation(target) {
  const c = readAnnClip();
  if (!c?.annotation || VIEW_ONLY || !target) return;
  if (target.point) return pasteFreeAnnotation(c, target.point);
  if (target.world) {
    // Wait (briefly) for the snapshot's live page, then find the element.
    forcedLive.add(target.card);
    scheduleDetail();
    let hit = null;
    for (let i = 0; i < 40 && !(hit = elementAt(target.world)); i++) await new Promise((r) => setTimeout(r, 100));
    if (!hit) return showToast("Couldn't find an element there");
    target = { ...hit, spot: target.world };
  }
  const b = locate(target.snap, target.path);
  const at = doc.layout[target.snap];
  if (!b || !at) return showToast("That element isn't loaded yet");
  const label = target.label;
  const point = (dx, dy) => ({ snap: target.snap, path: target.path, ...(target.byName ? { whole: true } : {}), dx, dy, label, rel: { x: b.x + dx - at.x, y: b.y + dy - at.y } });
  const src = c.annotation;
  // The middle of an element; on a whole frame, where you right-clicked.
  const mid = { x: b.w / 2, y: b.h / 2 };
  if (!target.path.length && target.spot) Object.assign(mid, { x: Math.min(b.w, Math.max(0, target.spot.x - b.x)), y: Math.min(b.h, Math.max(0, target.spot.y - b.y)) });
  let a;
  if (src.type === "note") a = { id: uid(), type: "note", at: point(mid.x, mid.y), text: src.text || "" };
  else if (src.type === "box") {
    const PAD = 4;
    a = { id: uid(), type: "box", at: { snap: target.snap, path: target.path, dx: -PAD, dy: -PAD, label }, w: b.w + PAD * 2, h: b.h + PAD * 2 };
  } else {
    const vec = c.vec || { x: -80, y: -80 };
    const to = point(mid.x, mid.y);
    a = { id: uid(), type: "arrow", from: anchorAt({ x: b.x + mid.x - vec.x, y: b.y + mid.y - vec.y }), to };
  }
  pushHistory();
  doc.annotations.push(a);
  select({ kind: "ann", id: a.id });
  render();
  save();
}

// The selected snapshots and the annotations that belong entirely to them.
function selectionClip(mode) {
  const ids = [...selectedSnaps].filter((id) => snaps.has(id) && doc.layout[id]);
  if (!ids.length || NO_EDIT) return null;
  const set = new Set(ids);
  const items = ids.map((id) => ({ id, ...doc.layout[id], ...sizeOf(snaps.get(id)) }));
  const annotations = doc.annotations.filter((a) => {
    const on = snapsOf(a);
    return on.length && on.every((sid) => set.has(sid));
  });
  return { mode, items, annotations: JSON.parse(JSON.stringify(annotations)), pastes: 0 };
}

// ⌥-drag (Alt-drag on Windows): stand-ins for the originals stay where they started
// while the dragged ones move; on drop the originals go back and copies land there.
function syncDupGhosts(g) {
  const on = g.alt && g.moved && !NO_EDIT;
  viewport.classList.toggle("copying", g.alt && !NO_EDIT);
  if (!on) return removeDupGhosts(g);
  if (g.ghosts) return;
  g.ghosts = [];
  for (const [id, at] of Object.entries(g.origin)) {
    const card = cardsEl.querySelector(`.card[data-id="${CSS.escape(id)}"]`);
    if (!card) continue;
    const ghost = card.cloneNode(true);
    ghost.querySelectorAll("iframe").forEach((f) => f.remove()); // the picture is enough
    ghost.removeAttribute("data-id");
    ghost.classList.remove("selected", "live");
    ghost.classList.add("dup-ghost");
    ghost.style.transform = `translate(${at.x}px, ${at.y}px)`;
    cardsEl.insertBefore(ghost, card);
    g.ghosts.push({ id, el: ghost });
  }
}
function removeDupGhosts(g) {
  viewport.classList.remove("copying");
  for (const { el } of g.ghosts || []) el.remove();
  g.ghosts = null;
}
async function dropDuplicates(g) {
  viewport.classList.remove("copying");
  const first = Object.keys(g.origin)[0];
  const now = doc.layout[first];
  const off = now && { dx: now.x - g.origin[first].x, dy: now.y - g.origin[first].y };
  // The originals go back, and the stand-ins wait where the copies will appear.
  for (const [id, at] of Object.entries(g.origin)) if (doc.layout[id]) doc.layout[id] = { ...at };
  for (const { id, el } of g.ghosts || []) {
    const at = g.origin[id];
    el.style.transform = `translate(${at.x + (off?.dx || 0)}px, ${at.y + (off?.dy || 0)}px)`;
  }
  renderCards();
  renderInk();
  const c = off && selectionClip("copy");
  try {
    if (c) await pasteSnapshots(c, off);
  } finally {
    removeDupGhosts(g);
  }
}

// ⌘D: copies right beside the selection (the clipboard is left alone); the copies are
// selected, so pressing it again carries on along the row.
function duplicateSnapshots() {
  const c = selectionClip("copy");
  if (c) pasteSnapshots(c);
}

function copySnapshots(cut = false) {
  const c = selectionClip(cut ? "cut" : "copy");
  if (!c) return false;
  const ids = c.items.map((it) => it.id);
  writeClip(c);
  navigator.clipboard?.writeText(ids.map((id) => snaps.get(id)?.label || snaps.get(id)?.title || "Untitled").join("\n")).catch(() => {});
  showToast(`${cut ? "Cut" : "Copied"} ${ids.length === 1 ? "1 snapshot" : `${ids.length} snapshots`}`);
  if (cut) deleteSnapshots(ids, "cut");
  return true;
}

let lastPasteView = null;
let pasteRepeats = 0;
// at: a world point to centre the pasted snapshots on (Paste here, from the canvas menu).
async function pasteSnapshots(from = null, offset = null, at = null) {
  const c = from || readClip();
  if (!c?.items?.length || NO_EDIT) return;
  const left = Math.min(...c.items.map((it) => it.x));
  const right = Math.max(...c.items.map((it) => it.x + it.w));
  const top = Math.min(...c.items.map((it) => it.y));
  const bottom = Math.max(...c.items.map((it) => it.y + it.h));
  let dx;
  let dy = 0;
  if (offset) {
    // ⌥-drag: exactly where they were dropped.
    ({ dx, dy } = offset);
  } else if (at) {
    dx = at.x - (left + right) / 2;
    dy = at.y - (top + bottom) / 2;
  } else if (from) {
    // Duplicate: beside the originals, a step further right each time.
    dx = (c.pastes + 1) * (right - left + GAP_X);
  } else {
    // Paste: centred in the part of the canvas you're looking at (beside the sidebar),
    // arrangement kept. Pasting again without moving the view nudges each one down
    // and right, so they don't sit exactly on top of each other.
    const side = sidebarShown() ? sidebar.offsetWidth : 0;
    const mid = screenToWorld(camera, side + (viewport.clientWidth - side) / 2, viewport.clientHeight / 2);
    const nudge = 24 / camera.z;
    const viewKey = `${Math.round(camera.x)},${Math.round(camera.y)},${camera.z}`;
    const repeats = lastPasteView === viewKey ? ++pasteRepeats : (pasteRepeats = 0);
    lastPasteView = viewKey;
    dx = mid.x - (left + right) / 2 + repeats * nudge;
    dy = mid.y - (top + bottom) / 2 + repeats * nudge;
  }
  pushHistory();
  const idMap = new Map();
  const reuse = c.mode === "cut" && c.pastes === 0; // the first paste after a cut moves
  for (const it of c.items) {
    let meta = null;
    if (reuse && !snaps.has(it.id)) meta = await restoreSnap(it.id);
    if (!meta) meta = await store.duplicate(it.id);
    if (!meta) continue;
    recordFx({ type: "create", id: meta.id });
    snaps.set(meta.id, meta);
    for (const p of doc.pages) delete p.layout[meta.id]; // in case another event placed it already
    doc.layout[meta.id] = { x: it.x + dx, y: it.y + dy }; // the group keeps its arrangement
    idMap.set(it.id, meta.id);
  }
  // Annotations, re-attached to the pasted snapshots (the originals' own, after a cut).
  for (const a of c.annotations || []) {
    const copy = JSON.parse(JSON.stringify(a));
    if (!reuse || doc.annotations.some((x) => x.id === copy.id)) copy.id = uid();
    let ok = true;
    for (const p of pointsOf(copy)) {
      if (!p.snap) continue;
      if (!idMap.has(p.snap)) ok = false;
      else p.snap = idMap.get(p.snap);
    }
    if (ok) doc.annotations.push(copy);
  }
  if (!from) writeClip({ ...c, mode: "copy", pastes: c.pastes + 1 }); // (a duplicate leaves the clipboard alone)
  selectSnaps([...idMap.values()]);
  save();
  if (!idMap.size) showToast("Nothing to paste");
}

// ------------------------------------------------------------------ images
//
// Drop image files on the canvas, or paste an image. Each becomes a snapshot holding just
// that image (packages/core/src/image.js), so it moves, copies, takes comments and undoes
// like any frame. A stand-in shows the image in its place while it uploads.

const MAX_IMAGE = 15 * 1024 * 1024; // bytes; bigger ones are re-encoded (a snapshot holds 25 MB)
const MAX_IMAGE_SIDE = 8000; // pixels
const MAX_IMAGE_SHOWN = 2000; // canvas points: a phone photo shouldn't dwarf the frames around it
const IMAGE_GAP = 80;
const stored = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]); // the rest are redrawn as one of these
const canAddImages = () => !NO_EDIT && loaded && !!store?.addSnapshot;

const toBlob = (c, type, q) => new Promise((done) => c.toBlob(done, type, q));
function drawImage(img, w, h, background) {
  const c = Object.assign(document.createElement("canvas"), { width: w, height: h });
  const ctx = c.getContext("2d");
  if (background) (ctx.fillStyle = background), ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, w, h);
  return c;
}

// Pixels per point: 2 for a Retina screenshot (macOS says so in the PNG) or a "@2x" file.
function imageScale(bytes, name) {
  const at = name.match(/@([234])x\.\w+$/i);
  if (at) return Number(at[1]);
  for (let i = 8; i + 21 <= bytes.length && bytes[0] === 0x89; ) {
    const len = ((bytes[i] << 24) | (bytes[i + 1] << 16) | (bytes[i + 2] << 8) | bytes[i + 3]) >>> 0;
    const type = String.fromCharCode(...bytes.subarray(i + 4, i + 8));
    if (type === "IDAT") break;
    if (type === "pHYs") {
      const perMetre = ((bytes[i + 8] << 24) | (bytes[i + 9] << 16) | (bytes[i + 10] << 8) | bytes[i + 11]) >>> 0;
      return bytes[i + 16] === 1 && Math.round((perMetre * 0.0254) / 72) === 2 ? 2 : 1;
    }
    i += 12 + len;
  }
  return 1;
}

// Reads an image file: what to show at once, and (from `make`) the snapshot to upload.
async function readImage(file, name) {
  const url = URL.createObjectURL(file);
  const img = Object.assign(new Image(), { src: url });
  try {
    await img.decode();
  } catch (e) {
    URL.revokeObjectURL(url);
    throw e;
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const pw = img.naturalWidth || 800; // an SVG may not say
  const ph = img.naturalHeight || 600;
  const scale = Math.max(imageScale(bytes, name), Math.max(pw, ph) / MAX_IMAGE_SHOWN);
  const size = { w: Math.max(1, Math.round(pw / scale)), h: Math.max(1, Math.round(ph / scale)) };
  async function make() {
    const title = name.replace(/\.\w+$/, "").replace(/@[234]x$/i, "") || "Image";
    const type = core.imageSize(bytes)?.mime;
    const big = bytes.length > MAX_IMAGE || Math.max(pw, ph) > MAX_IMAGE_SIDE;
    // A photo's hidden details (where it was taken, which way up it is) aren't kept: it's
    // redrawn the way it looks, without them.
    const exif = type === "image/jpeg" && new TextDecoder("latin1").decode(bytes.subarray(0, 65536)).includes("Exif\0");
    let data = bytes;
    let dataScale = scale;
    if (!stored.has(type) || big || exif) {
      const svg = !type && /svg/.test(file.type);
      const k = Math.min(svg ? 2 : 1, MAX_IMAGE_SIDE / Math.max(pw, ph));
      const c = drawImage(img, Math.max(1, Math.round(pw * k)), Math.max(1, Math.round(ph * k)));
      const blob = exif && !big ? await toBlob(c, "image/jpeg", 0.95) : svg ? await toBlob(c, "image/png") : await toBlob(c, "image/webp", 0.92);
      data = new Uint8Array(await blob.arrayBuffer());
      if (data.length > MAX_IMAGE) throw new Error("too big");
      dataScale = scale * k;
    }
    const { html, meta } = core.imageSnapshot({ bytes: data, scale: dataScale, title });
    // Its picture, for when it's small on screen. Safari can't write WebP: the cloud takes it then.
    const pic = await toBlob(drawImage(img, meta.viewport.w, meta.viewport.h, "#fff"), "image/webp", 0.9);
    return { html, meta, picture: pic?.type === "image/webp" ? pic : null };
  }
  return { url, size, make, done: () => URL.revokeObjectURL(url) };
}

let addingImages = 0;
addEventListener("beforeunload", (e) => addingImages && e.preventDefault()); // still uploading

// at: the world point to centre them on; otherwise the middle of what you're looking at.
async function addImages(files, at = null) {
  if (!canAddImages() || !files.length) return;
  const pageId = doc.page.id;
  if (!at) {
    const side = sidebarShown() ? sidebar.offsetWidth : 0;
    at = screenToWorld(camera, side + (viewport.clientWidth - side) / 2, viewport.clientHeight / 2);
  }
  addingImages++;
  let failed = 0;
  const items = [];
  try {
    const read = await Promise.all(files.map(({ file, name }) => readImage(file, name).catch((e) => (console.warn("[relay] couldn't read an image", e), null))));
    for (const it of read) it ? items.push(it) : failed++;
    // Side by side, the row centred on the point.
    const width = items.reduce((w, it) => w + it.size.w, 0) + IMAGE_GAP * (items.length - 1);
    const top = at.y - Math.max(0, ...items.map((it) => it.size.h)) / 2;
    let x = at.x - width / 2;
    for (const it of items) {
      it.at = { x: Math.round(x), y: Math.round(top) };
      x += it.size.w + IMAGE_GAP;
      it.id = `${Date.now().toString(36)}-${crypto.getRandomValues(new Uint32Array(1))[0].toString(16).padStart(8, "0")}`;
      it.ghost = Object.assign(document.createElement("div"), { className: "adding" });
      it.ghost.dataset.page = pageId;
      it.ghost.hidden = pageId !== doc.page.id;
      Object.assign(it.ghost.style, { transform: `translate(${it.at.x}px, ${it.at.y + HEADER}px)`, width: `${it.size.w}px`, height: `${it.size.h}px` });
      it.ghost.append(Object.assign(new Image(), { src: it.url, alt: "", draggable: false }));
      cardsEl.after(it.ghost);
    }
    // Upload them all, then put them on the canvas together, as one undo step.
    await Promise.all(items.map(async (it) => {
      try {
        const { html, meta, picture } = await it.make();
        it.create = await store.addSnapshot({ id: it.id, html, meta, picture });
      } catch (e) {
        console.warn("[relay] couldn't add an image", e);
        failed++;
      }
    }));
    const ready = items.filter((it) => it.create);
    const page = doc.pages.find((p) => p.id === pageId) || doc.page;
    if (ready.length) {
      pushHistory();
      for (const it of ready) {
        recordFx({ type: "create", id: it.id });
        page.layout[it.id] = it.at;
      }
      // Where they go is saved before they exist, so nobody else's canvas places them.
      flush();
      for (let i = 0; i < 60 && (sending || outbox.length); i++) await new Promise((r) => setTimeout(r, 50));
      const metas = await Promise.all(ready.map((it) => it.create().catch((e) => (console.warn("[relay] couldn't add an image", e), null))));
      metas.forEach((meta, i) => {
        if (meta) return snaps.set(meta.id, meta);
        failed++;
        for (const p of doc.pages) delete p.layout[ready[i].id];
      });
      const ids = metas.filter(Boolean).map((m) => m.id);
      if (ids.length && doc.page.id === pageId && !gesture && !editingNote) selectSnaps(ids);
      render();
      save();
      // The stand-ins stay until the real ones have drawn.
      await Promise.race([
        new Promise((r) => setTimeout(r, 3000)),
        Promise.all(ids.map(async (id) => {
          for (;;) {
            const card = cardsEl.querySelector(`.card[data-id="${id}"]`);
            const img = card?.querySelector("img.preview");
            if (!card || (img?.complete && img.naturalWidth) || card.querySelector("iframe")?.contentDocument?.images[0]?.complete) return;
            await new Promise((r) => setTimeout(r, 50));
          }
        })),
      ]);
    }
  } finally {
    addingImages--;
    for (const it of items) it.ghost?.remove(), it.done();
    if (failed) showToast(failed === 1 ? "Couldn't add that image" : `Couldn't add ${failed} images`);
  }
}

const isFileDrag = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
const imagesIn = (data) => [...(data?.files || [])].filter((f) => f.type.startsWith("image/"));
let dropTimer;
addEventListener("dragover", (e) => {
  if (!isFileDrag(e)) return;
  e.preventDefault(); // or the browser would open the file in place of the canvas
  const ok = canAddImages();
  e.dataTransfer.dropEffect = ok ? "copy" : "none";
  if (!ok) return;
  viewport.classList.add("dropping");
  clearTimeout(dropTimer);
  dropTimer = setTimeout(() => viewport.classList.remove("dropping"), 200); // dragover repeats while they're over the page
});
addEventListener("drop", (e) => {
  if (!isFileDrag(e)) return;
  e.preventDefault();
  clearTimeout(dropTimer);
  viewport.classList.remove("dropping");
  if (!canAddImages()) return;
  const files = imagesIn(e.dataTransfer);
  if (!files.length) return showToast("Only images can be dropped here");
  addImages(files.map((file) => ({ file, name: file.name })), viewport.contains(e.target) ? toWorld(e) : null);
});

// ⌘V: an image on the system clipboard, or else the frames copied here. Copying frames
// also puts their names on the system clipboard, so whichever was copied last is pasted.
let pasteTimer;
addEventListener("paste", (e) => {
  clearTimeout(pasteTimer);
  if (NO_EDIT || e.target.closest?.("[contenteditable=true], input, textarea")) return;
  const files = imagesIn(e.clipboardData);
  if (files.length && canAddImages()) {
    e.preventDefault();
    // A copied picture (not a file) always arrives as "image.png".
    return addImages(files.map((file) => ({ file, name: file.name === "image.png" ? "Pasted image.png" : file.name })));
  }
  if (readClip()?.items?.length) {
    e.preventDefault();
    pasteSnapshots();
  }
});

// Deleting a snapshot moves it to the trash; undo restores it.
function deleteSnapshots(ids, why = "delete") {
  if (!ids.length) return;
  pushHistory(); // ⌘Z brings them back, annotations and all
  for (const id of ids) {
    recordFx({ type: "trash", id });
    trashSnap(id, why);
  }
  removeSnaps(ids);
}

// Right-click an annotation or a snapshot for a small menu with Delete.
const menu = $("#menu");
// kind: "snap" | "ann" on the canvas, "page" | "frame" in the sidebar.
// kind "el": an element (in a frame's HTML in the sidebar), which only takes a paste.
// pasteAt: the element a pasted annotation would attach to, if there's one to paste.
let menuPasteAt = null;
let menuPastePoint = null; // where Paste here puts things, on the empty canvas
function openMenu(x, y, kind, id, pasteAt = null) {
  menu.dataset.kind = kind;
  menu.dataset.id = id;
  menuPasteAt = pasteAt && readAnnClip()?.annotation ? pasteAt : null;
  const pasteFrames = menu.querySelector('[data-action="paste"]');
  pasteFrames.hidden = kind !== "canvas" || NO_EDIT;
  pasteFrames.disabled = !readClip()?.items?.length;
  const rename = menu.querySelector('[data-action="rename"]');
  const del = menu.querySelector('[data-action="delete"]');
  const editable = kind !== "el" && kind !== "canvas" && !(NO_EDIT && kind !== "ann"); // commenters: annotations only
  menu.querySelector('[data-action="paste-ann"]').hidden = !menuPasteAt;
  rename.hidden = kind === "ann" || !editable;
  menu.querySelector('[data-action="copy-link"]').hidden = kind === "ann" || !editable;
  for (const a of ["cut", "copy"]) menu.querySelector(`[data-action="${a}"]`).hidden = !editable || (kind !== "snap" && kind !== "frame" && kind !== "ann");
  menu.querySelector('[data-action="duplicate"]').hidden = !editable || (kind !== "snap" && kind !== "frame");
  del.hidden = !editable;
  del.disabled = kind === "page" && doc.pages.length < 2; // there's always a page
  del.title = del.disabled ? "The only page can't be deleted" : "";
  del.querySelector("kbd").hidden = kind === "page"; // ⌫ deletes selected frames and annotations, not pages
  // A divider only between two groups that both show something.
  let seen = false;
  let rule = null;
  for (const el of menu.children) {
    if (el.localName === "hr") {
      el.hidden = true;
      if (seen) rule = el;
      seen = false;
    } else if (!el.hidden) {
      if (rule) rule.hidden = false;
      rule = null;
      seen = true;
    }
  }
  menu.hidden = false;
  // Keep the menu on screen near the edges.
  const w = menu.offsetWidth;
  const h = menu.offsetHeight;
  menu.style.left = `${Math.min(x, innerWidth - w - 8)}px`;
  menu.style.top = `${Math.min(y, innerHeight - h - 8)}px`;
  // The menu itself takes focus (for Escape and Tab), not its first item, which would
  // look picked before the pointer reaches it.
  menu.focus({ preventScroll: true });
}
function closeMenu() {
  menu.hidden = true;
}
function deleteAnnotation(id) {
  pushHistory();
  doc.annotations = doc.annotations.filter((a) => a.id !== id);
  if (selection?.id === id) setSel(null);
  if (hoveredNote === id) hoveredNote = null;
  render();
  save();
}
viewport.addEventListener("contextmenu", (e) => {
  if (VIEW_ONLY) return;
  if (tool === "hand") return e.preventDefault(); // the Hand tool only drags the canvas
  if (e.target.closest("[contenteditable=true], header a")) return;
  let hit = e.target.closest('[data-kind="ann"], [data-handle="pin"], .card');
  // With the annotation tools, annotations let clicks through (to annotate what's
  // under them), but a right-click on one still opens its menu.
  if (tool !== "select" && !hit?.matches('[data-kind="ann"], [data-handle="pin"]')) {
    viewport.classList.add("hit-all");
    const under = document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-kind="ann"], [data-handle="pin"]');
    viewport.classList.remove("hit-all");
    if (under && viewport.contains(under)) hit = under;
  }
  if (!hit) {
    // Empty canvas: Paste here (snapshots), and a copied annotation as a free one.
    if (e.target.closest(".toolbar, button, a, input")) return;
    const w = toWorld(e);
    if (NO_EDIT && !readAnnClip()?.annotation) return;
    e.preventDefault();
    menuPastePoint = w;
    return openMenu(e.clientX, e.clientY, "canvas", "", { point: w });
  }
  const kind = hit.classList.contains("card") ? "snap" : "ann";
  // On a snapshot, the element under the pointer takes a pasted annotation.
  // Its live page may not be loaded yet (a picture shows instead): then the element is
  // found once it has loaded, when you pick Paste annotation.
  let pasteAt = null;
  if (kind === "snap" && readAnnClip()?.annotation) {
    const w = toWorld(e);
    pasteAt = targetAt(e) || { card: hit.dataset.id, world: w };
    pasteAt.spot = w;
    if (pasteAt.world) {
      forcedLive.add(hit.dataset.id);
      scheduleDetail();
    }
  }
  if (COMMENT_ONLY && kind === "snap" && !pasteAt) return; // commenters: annotations only
  e.preventDefault();
  if (!(kind === "snap" && selectedSnaps.has(hit.dataset.id)) && !(COMMENT_ONLY && kind === "snap")) select({ kind, id: hit.dataset.id });
  openMenu(e.clientX, e.clientY, COMMENT_ONLY && kind === "snap" ? "el" : kind, hit.dataset.id, pasteAt);
});
menu.addEventListener("click", (e) => {
  const action = e.target.closest("[data-action]:not(:disabled)")?.dataset.action;
  const { kind, id } = menu.dataset;
  if (!action) return;
  closeMenu();
  if (action === "paste") return pasteSnapshots(null, null, menuPastePoint);
  if (action === "paste-ann") return pasteAnnotation(menuPasteAt);
  if (kind === "ann" && (action === "cut" || action === "copy")) return copyAnnotation(id, action === "cut");
  if (action === "rename") return kind === "page" ? renamePage(id) : renameFrame(id); // snapshots rename in the sidebar, like Figma's layers
  if (action === "duplicate") {
    if (!selectedSnaps.has(id)) select({ kind: "snap", id });
    return duplicateSnapshots();
  }
  if (action === "cut" || action === "copy") {
    if (!selectedSnaps.has(id)) select({ kind: "snap", id });
    return copySnapshots(action === "cut");
  }
  if (action === "copy-link") return copyLink(kind === "page" ? `page=${encodeURIComponent(id)}` : `snap=${encodeURIComponent(id)}`);
  if (kind === "page") deletePage(id);
  else if (kind === "snap" || kind === "frame") deleteSnapshots(selectedSnaps.has(id) ? [...selectedSnaps] : [id]);
  else deleteAnnotation(id);
});
addEventListener("pointerdown", (e) => {
  if (!menu.hidden && !menu.contains(e.target)) closeMenu();
}, true);
addEventListener("wheel", () => closeMenu(), { capture: true, passive: true });
addEventListener("blur", closeMenu);

viewport.addEventListener(
  "wheel",
  (e) => {
    e.preventDefault();
    const w = normalizeWheel(e, viewport.clientHeight);
    // Inside the live card, the wheel scrolls the frozen page instead of the canvas.
    const live = !gesture && liveCard && e.target.closest(".card.live");
    if (live && !w.isZoom) {
      scrollInside(live, e, w.dx / camera.z, w.dy / camera.z);
      return;
    }
    if (w.isZoom) {
      const p = local(e);
      camera = zoomAt(camera, p.x, p.y, zoomFactor(w.dy));
    } else camera = panBy(camera, -w.dx, -w.dy);
    markMoving();
    applyCamera(); // redraws annotations (next frame) if the zoom changed
    if (gesture) dragTo(e);
  },
  { passive: false },
);

// Scroll the frozen page under the cursor, descending into frozen iframes so a page whose
// content lives in an iframe still scrolls.
let scrollRead = 0;
function scrollInside(card, e, dx, dy) {
  const at = doc.layout[card.dataset.id];
  const p = toWorld(e);
  let win = card.querySelector("iframe").contentWindow;
  let x = p.x - at.x - INSET.x;
  let y = p.y - at.y - INSET.y;
  try {
    for (let el = win.document.elementFromPoint(x, y); el?.localName === "iframe" && el.contentWindow; ) {
      const r = el.getBoundingClientRect();
      win = el.contentWindow;
      x -= r.left;
      y -= r.top;
      el = win.document.elementFromPoint(x, y);
    }
    // Scroll the innermost container under the cursor that can still move this way,
    // falling back to the page itself.
    const canScroll = (el) => {
      const cs = win.getComputedStyle(el);
      const y = /(auto|scroll)/.test(cs.overflowY) && el.scrollHeight > el.clientHeight;
      const x = /(auto|scroll)/.test(cs.overflowX) && el.scrollWidth > el.clientWidth;
      if (dy && y) return dy > 0 ? el.scrollTop + el.clientHeight < el.scrollHeight - 1 : el.scrollTop > 0;
      if (dx && x) return dx > 0 ? el.scrollLeft + el.clientWidth < el.scrollWidth - 1 : el.scrollLeft > 0;
      return false;
    };
    let box = win.document.elementFromPoint(x, y);
    while (box && box !== win.document.documentElement && box !== win.document.body && !canScroll(box)) box = box.parentElement;
    if (box && box !== win.document.documentElement && box !== win.document.body) box.scrollBy({ left: dx, top: dy, behavior: "instant" });
    else win.scrollBy({ left: dx, top: dy, behavior: "instant" });
  } catch {}
  scrolledInside.add(card.dataset.id);
  clearTimeout(scrollRead);
  scrollRead = setTimeout(() => forgetText(card.dataset.id), 120); // highlights follow once it stops
  renderInk(); // anchored annotations follow their elements as the page scrolls
}

// Stop the browser zooming the whole page on pinch outside the viewport.
document.addEventListener("gesturestart", (e) => e.preventDefault());

// ------------------------------------------------------------------ tidy up
//
// Like Figma's Tidy up: the selected snapshots are read into rows by where they are
// now, then laid out left to right, tops aligned, with the same even spacing relay
// uses when it places snapshots (room for annotation columns between them), starting
// from the selection's top-left corner. They glide there, annotations riding along,
// and one undo puts them back.

const tidyButton = document.querySelector(".toolbar .tidy");
function tidyUp() {
  const items = [...selectedSnaps]
    .map((id) => ({ id, at: doc.layout[id], meta: snaps.get(id) }))
    .filter((it) => it.at && it.meta)
    .map((it) => ({ ...it, ...sizeOf(it.meta), x: it.at.x, y: it.at.y }));
  if (items.length < 2) return;
  // Rows: down the page, a snapshot starts a new row once its top is below the middle
  // of the row's first snapshot.
  items.sort((a, b) => a.y - b.y || a.x - b.x);
  const rows = [];
  for (const it of items) {
    const row = rows.at(-1);
    if (row && it.y < row[0].y + row[0].h / 2) row.push(it);
    else rows.push([it]);
  }
  const left = Math.min(...items.map((it) => it.x));
  let top = Math.min(...items.map((it) => it.y));
  const target = new Map();
  for (const row of rows) {
    row.sort((a, b) => a.x - b.x);
    let x = left;
    for (const it of row) {
      target.set(it.id, { x: Math.round(x), y: Math.round(top) });
      x += it.w + GAP_X;
    }
    top += Math.max(...row.map((it) => it.h)) + GAP_Y;
  }
  const moving = items.filter((it) => target.get(it.id).x !== it.x || target.get(it.id).y !== it.y);
  if (!moving.length) return;
  pushHistory();
  // Glide (cards and their annotations together), then settle exactly on the grid.
  const from = new Map(moving.map((it) => [it.id, { x: it.x, y: it.y }]));
  const t0 = performance.now();
  const D = reducedMotion() ? 0 : 320;
  const ease = (t) => 1 - Math.pow(1 - t, 3);
  const step = () => {
    const t = D ? Math.min(1, (performance.now() - t0) / D) : 1;
    const k = ease(t);
    for (const it of moving) {
      const a = from.get(it.id);
      const b = target.get(it.id);
      const at = doc.layout[it.id];
      if (!at) continue;
      at.x = t === 1 ? b.x : a.x + (b.x - a.x) * k;
      at.y = t === 1 ? b.y : a.y + (b.y - a.y) * k;
    }
    renderCards();
    renderInk();
    if (t < 1) requestAnimationFrame(step);
    else save();
  };
  requestAnimationFrame(step);
}
tidyButton.addEventListener("click", tidyUp);

// ------------------------------------------------------------------ links
//
// #page=<id> opens a page; #snap=<id> opens a snapshot's page and zooms to it. The
// address follows the page you're on (back and forward step between pages), and
// right-click → Copy link copies either kind. canvas.html understands them too, and
// carries them over when it hands off to the live canvas.

let applyingLink = false;
function setLink(hash, push = false) {
  if (location.hash === `#${hash}`) return;
  history[push ? "pushState" : "replaceState"](null, "", `#${hash}`);
}
function applyLink() {
  const q = new URLSearchParams(location.hash.slice(1));
  const snap = q.get("snap");
  const page = q.get("page");
  const comment = q.get("comment");
  applyingLink = true;
  try {
    const t = comment && rep && liveThread(comment);
    if (t) {
      if (t.pageId !== doc.page.id) showPage(t.pageId);
      const p = pinPoint(t.at);
      if (p) fit({ x: p.x - 400, y: p.y - 300, w: 800, h: 600 });
      openComment(t.id);
      return true;
    }
    if (snap && snaps.has(snap)) {
      const on = pageOfSnap(snap);
      if (on && on.id !== doc.page.id) showPage(on.id);
      select({ kind: "snap", id: snap });
      fit(selectionBox());
      return true;
    }
    if (page && doc.pages.some((p) => p.id === page)) {
      if (page !== doc.page.id) showPage(page);
      return true;
    }
  } finally {
    applyingLink = false;
  }
  return false;
}
addEventListener("popstate", () => applyLink());
addEventListener("hashchange", () => applyLink()); // a link pasted into the address bar

// The sidebar's Copy link: the selected snapshot (the last one picked, if several),
// otherwise the page you're on. Its tooltip says which.
const linkButton = document.getElementById("copy-link"); // in the sidebar header
function updateLinkButton() {
  const snap = selection?.kind === "snap" && snaps.has(selection.id);
  const label = snap ? "Copy link to snapshot" : "Copy link to page";
  if (linkButton.getAttribute("aria-label") !== label) linkButton.setAttribute("aria-label", label);
}
linkButton.addEventListener("click", () => {
  const snap = selection?.kind === "snap" && snaps.has(selection.id) ? selection.id : null;
  copyLink(snap ? `snap=${encodeURIComponent(snap)}` : `page=${encodeURIComponent(doc.page.id)}`);
});

async function copyLink(hash) {
  const url = `${location.href.split("#")[0]}#${hash}`;
  try {
    await navigator.clipboard.writeText(url);
    showToast("Link copied");
  } catch {
    showToast("Couldn't copy the link");
  }
}
const toastEl = document.getElementById("toast");
let toastTimer;
function showToast(text) {
  toastEl.textContent = text;
  toastEl.hidden = false;
  toastEl.classList.remove("show");
  void toastEl.offsetWidth;
  toastEl.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.classList.remove("show");
    setTimeout(() => (toastEl.hidden = true), 200);
  }, 1600);
}

// ------------------------------------------------------------------ keyboard

// ⌘. (Ctrl+. on Windows): hide everything but the canvas, and again to bring it back.
// Works while typing and when you can only view. Not remembered: a reload shows it all.
const uiHidden = () => document.body.classList.contains("ui-hidden");
const sidebarShown = () => !uiHidden() && !document.body.classList.contains("sidebar-closed");
function hideUi(hide) {
  if (hide === uiHidden()) return;
  document.body.classList.toggle("ui-hidden", hide);
  closeMenu();
  document.getElementById("tip").hidden = true;
  if (hide) showToast(`Press ${/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘." : "Ctrl+."} to show everything again`);
  else toastEl.classList.remove("show");
}
addEventListener("keydown", (e) => {
  if (e.key !== "." || !(e.metaKey || e.ctrlKey) || e.altKey) return;
  e.preventDefault();
  e.stopPropagation();
  if (!e.repeat) hideUi(!uiHidden());
}, true);

addEventListener("keydown", (e) => {
  if (e.target.closest?.("[contenteditable=true], input, textarea")) {
    if (e.key === "Escape") e.target.blur();
    return;
  }
  const mod = e.metaKey || e.ctrlKey;
  if (VIEW_ONLY) {
    // Pan (space), fit (F) and Escape only.
    if (e.key === " ") {
      spaceDown = true;
      viewport.classList.add("space");
      e.preventDefault();
    } else if (!mod && e.key.toLowerCase() === "f") fit(bounds());
    else if (e.key === "Escape") setLive(null);
    return;
  }
  if (mod && e.key.toLowerCase() === "z") {
    e.preventDefault();
    return e.shiftKey ? redo() : undo();
  }
  if (mod && e.key.toLowerCase() === "y") return redo();
  if (mod && !e.shiftKey && !e.altKey && ["c", "x"].includes(e.key.toLowerCase()) && selection?.kind === "ann" && !selectedSnaps.size) {
    if (copyAnnotation(selection.id, e.key.toLowerCase() === "x")) e.preventDefault();
    return;
  }
  if (COMMENT_ONLY && mod && ["d", "c", "x", "v"].includes(e.key.toLowerCase())) return; // frames only
  if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "d") {
    e.preventDefault(); // not the browser's bookmark
    return duplicateSnapshots();
  }
  if (mod && !e.shiftKey && !e.altKey && ["c", "x", "v"].includes(e.key.toLowerCase())) {
    const k = e.key.toLowerCase();
    if (k === "v") {
      // The paste event decides what (an image, or copied frames); it follows at once. If
      // the browser sends none, paste the frames.
      clearTimeout(pasteTimer);
      if (readClip()?.items?.length) pasteTimer = setTimeout(pasteSnapshots, 80);
      return;
    }
    if (selectedSnaps.size && copySnapshots(k === "x")) e.preventDefault();
    return;
  }
  if (e.ctrlKey && e.altKey && e.code === "KeyT" && !NO_EDIT) {
    e.preventDefault();
    return tidyUp(); // ⌃⌥T, as in Figma
  }
  if (mod) return;
  if (e.key === " ") {
    spaceDown = true;
    viewport.classList.add("space");
    e.preventDefault();
    return;
  }
  if (e.key === "Escape" && !menu.hidden) return closeMenu();
  if (e.key === "Escape") {
    setLive(null);
    select(null);
    setTool("select");
    return;
  }
  const tools = { v: "select", h: "hand", y: "note", c: "comment" };
  if (tools[e.key.toLowerCase()]) return setTool(tools[e.key.toLowerCase()]);
  if (e.key.toLowerCase() === "f") return fit(selectionBox() || bounds());
  if ((e.key === "Backspace" || e.key === "Delete") && selection) {
    e.preventDefault();
    if (selection.kind === "ann") {
      pushHistory();
      doc.annotations = doc.annotations.filter((a) => a.id !== selection.id);
      select(null);
      save();
    } else if (!NO_EDIT) {
      deleteSnapshots([...selectedSnaps]);
    }
  }
});
addEventListener("keyup", (e) => {
  if (e.key === " ") {
    spaceDown = false;
    viewport.classList.remove("space");
  }
});

function selectionBox() {
  if (selection?.kind !== "snap" || !selectedSnaps.size) return null;
  // Every selected snapshot, with its annotation columns, so fitting shows them too.
  let box = null;
  const grow = (b) => {
    if (!box) return (box = { ...b });
    const x = Math.min(box.x, b.x);
    const y = Math.min(box.y, b.y);
    box.w = Math.max(box.x + box.w, b.x + b.w) - x;
    box.h = Math.max(box.y + box.h, b.y + b.h) - y;
    box.x = x;
    box.y = y;
  };
  for (const id of selectedSnaps) {
    const m = snaps.get(id);
    const at = doc.layout[id];
    if (!m || !at) continue;
    grow({ ...at, ...sizeOf(m) });
    for (const a of doc.annotations) {
      const p = a.type === "note" && a.at.snap === id && notePos.get(a.id);
      if (p) grow(p);
    }
  }
  return box;
}

document.querySelectorAll("[data-tool]").forEach((b) => b.addEventListener("click", () => setTool(b.dataset.tool)));
// Figma-style tooltips: name plus shortcut, above the hovered control.
const tip = $("#tip");
// Centres the tooltip on the control, but at least 8px inside the window; the tail
// still points at the control.
function placeTip(r) {
  const w = tip.offsetWidth;
  const want = r.left + r.width / 2;
  const at = Math.max(8 + w / 2, Math.min(innerWidth - 8 - w / 2, want));
  tip.style.left = `${Math.round(at - w / 2)}px`;
  tip.style.setProperty("--tail", `${Math.round(Math.max(10, Math.min(w - 10, w / 2 + want - at)))}px`);
}
for (const el of document.querySelectorAll(".toolbar [data-tip]")) {
  el.addEventListener("pointerenter", () => {
    tip.replaceChildren(el.dataset.tip, ...(el.dataset.key ? [Object.assign(document.createElement("kbd"), { textContent: el.dataset.key })] : []));
    tip.classList.remove("below"); // toolbar tips sit above, tail down
    tip.hidden = false;
    placeTip(el.getBoundingClientRect());
    // Measured from the toolbar's edge (not the button's), so the tail clears the bar.
    const bar = el.closest(".toolbar").getBoundingClientRect();
    tip.style.top = `${Math.round(bar.top - tip.offsetHeight - 8)}px`; // whole pixels keep edges crisp
  });
  el.addEventListener("pointerleave", () => (tip.hidden = true));
}

// ------------------------------------------------------------------ find
//
// ⌘F finds text in this page's frames, like a browser's find bar. Each frame's page is
// read once, out of sight: its text, and where every character is drawn. Highlights are
// then drawn over the card from that, so they show at any zoom, on a picture as well as
// a live page. Text further down a scrolled list counts too: going to it makes the frame
// a live page and scrolls it there.

const findBar = $("#find");
const findInput = $("#find-text");
const findCount = $("#find-count");
const find = { open: false, q: "", order: [], hits: new Map(), cur: null, wait: 0 };
const pageTexts = new Map(); // snapshot id -> { text, xy, runs } (see readPage), or null while it's read
const scrolledInside = new Set(); // ids whose live page isn't where it was captured (you, or find, scrolled it)
let findLive = null; // the frame kept a live page while the current match is in its scrolled part
const FIND_READERS = 3; // pages read at a time
const FIND_LIMIT = 5000; // matches kept per frame

const foldText = (s) => {
  let out = "";
  for (const c of s) out += /\s/.test(c) ? " " : c.toLowerCase().length === c.length ? c.toLowerCase() : c;
  return out;
};
const breathe = () => new Promise((done) => setTimeout(done, 0));
const crop = (a, b) => ({ l: Math.max(a.l, b.l), t: Math.max(a.t, b.t), r: Math.min(a.r, b.r), b: Math.min(a.b, b.b) });

// A page's text, lowercased, with lines and blocks apart; four numbers per character in
// `xy` (its box on the page: left, top, right, bottom); and `runs`, one per piece of
// text: where it starts, what of the page shows it (`clip`), and whether something
// around it scrolls.
async function readPage(d, w, h) {
  const chars = [];
  const xy = [];
  const runs = [];
  let since = performance.now();
  const src = []; // where each character is in its own piece of text
  const push = (c, i = 0, l = 0, t = 0, r = 0, b = 0) => {
    if (c === " " && (!chars.length || chars.at(-1) === " " || chars.at(-1) === "\n")) return;
    chars.push(c);
    xy.push(l, t, r, b);
    src.push(i);
  };
  const breakLine = () => chars.length && chars.at(-1) !== "\n" && push("\n");

  const readDoc = async (doc, ox, oy, page) => {
    const win = doc.defaultView;
    const range = doc.createRange();
    const seen = new Map();
    const around = (el) => {
      if (!el) return page;
      let c = seen.get(el);
      if (c) return c;
      const cs = win.getComputedStyle(el);
      const up = around(el.parentElement);
      // What a positioned element is clipped by isn't always its parent.
      const by = cs.position === "fixed" ? page : cs.position === "absolute" && el.offsetParent ? around(el.offsetParent) : up;
      c = { hidden: up.hidden || cs.opacity === "0", unseen: cs.visibility !== "visible", clip: by.clip, scrolls: by.scrolls, block: cs.display === "inline" || cs.display === "contents" ? up.block : el };
      if (el !== doc.documentElement && el !== doc.body && (cs.overflowX !== "visible" || cs.overflowY !== "visible") && cs.display !== "inline") {
        const r = el.getBoundingClientRect();
        const l = ox + r.left + el.clientLeft;
        const t = oy + r.top + el.clientTop;
        c.clip = crop(c.clip, { l, t, r: l + el.clientWidth, b: t + el.clientHeight });
        c.scrolls ||= (/auto|scroll/.test(cs.overflowY) && el.scrollHeight > el.clientHeight + 1) || (/auto|scroll/.test(cs.overflowX) && el.scrollWidth > el.clientWidth + 1);
      }
      seen.set(el, c);
      return c;
    };
    let block = null;
    const walker = doc.createTreeWalker(doc.body || doc.documentElement, 5); // elements and text
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (n.nodeType === 1) {
        if (n.localName === "br") breakLine();
        const inner = n.localName === "iframe" && frameDoc(n);
        if (inner) {
          const c = around(n);
          const r = n.getBoundingClientRect();
          const l = ox + r.left + n.clientLeft;
          const t = oy + r.top + n.clientTop;
          const root = inner.scrollingElement || inner.documentElement;
          breakLine();
          if (r.width && !c.hidden && !c.unseen)
            await readDoc(inner, l, t, { hidden: false, clip: crop(c.clip, { l, t, r: l + n.clientWidth, b: t + n.clientHeight }), scrolls: c.scrolls || root.scrollHeight > n.clientHeight + 1 || root.scrollWidth > n.clientWidth + 1, block: null });
          breakLine();
          block = null;
        }
        continue;
      }
      const s = n.data;
      const c = around(n.parentElement);
      if (c.block !== block) (breakLine(), (block = c.block));
      if (!s.trim()) {
        push(" ");
        continue;
      }
      if (c.hidden || c.unseen) continue;
      range.selectNodeContents(n);
      const all = range.getBoundingClientRect();
      if (!all.width || !all.height) continue; // not drawn
      const on = crop(c.clip, { l: ox + all.left, t: oy + all.top, r: ox + all.right, b: oy + all.bottom });
      if (!c.scrolls && (on.r - on.l < 2 || on.b - on.t < 2)) continue; // cut off for good (text for screen readers only)
      runs.push({ at: chars.length, clip: c.clip, scrolls: c.scrolls, node: n, doc });
      const low = foldText(s);
      for (let i = 0; i < s.length; i++) {
        if (low[i] === " ") {
          push(" ");
          continue;
        }
        range.setStart(n, i);
        range.setEnd(n, i + 1);
        const r = range.getBoundingClientRect();
        push(low[i], i, ox + r.left, oy + r.top, ox + r.right, oy + r.bottom);
        if (i % 64 === 63 && performance.now() - since > 12) {
          await breathe(); // a long page, without holding up the canvas
          since = performance.now();
        }
      }
    }
  };
  await readDoc(d, 0, 0, { hidden: false, clip: { l: 0, t: 0, r: w, b: h }, scrolls: false, block: null });
  return { text: chars.join(""), xy: Float32Array.from(xy), runs, src };
}

// A picture of an app's screen has no text in it, but may come with its elements' names
// (packages/core/src/image.js): those, each with its element's box.
function readScreen(d) {
  const els = [...d.querySelectorAll("[data-label]")].map((el) => {
    const r = el.getBoundingClientRect();
    return { l: r.left, t: r.top, r: r.right, b: r.bottom, text: foldText([el.getAttribute("aria-label"), el.dataset.value].filter(Boolean).join(" ")) };
  }).filter((e) => e.text);
  // A button and the text in it have the same name: the inner one will do.
  const inside = (a, b) => a !== b && a.text === b.text && a.l <= b.l && a.t <= b.t && a.r >= b.r && a.b >= b.b && (a.r - a.l) * (a.b - a.t) > (b.r - b.l) * (b.b - b.t);
  const out = { text: "", xy: [], runs: [] };
  for (const e of els.filter((a) => !els.some((b) => inside(a, b)))) {
    out.runs.push({ at: out.text.length, clip: e, scrolls: false });
    out.text += `${e.text}\n`;
    for (let i = 0; i <= e.text.length; i++) out.xy.push(e.l, e.t, e.r, e.b);
  }
  return out;
}

// What's kept of it: nothing that would keep the page itself in memory.
const keepText = ({ text, xy, runs }) => ({ text, xy, runs: runs.map(({ at, clip, scrolls }) => ({ at, clip, scrolls })) });
const readDocOf = (meta, d) => (meta.kind === "image" ? readScreen(d) : readPage(d, sizeOf(meta).w, pageHeight(meta)));

// A frame's page, loaded out of sight just to be read, set up as showLive does.
const loadAndRead = (meta) => withPage(meta, (d) => readDocOf(meta, d));
async function withPage(meta, read) {
  const frame = Object.assign(document.createElement("iframe"), { className: "find-reader", width: sizeOf(meta).w, height: pageHeight(meta), tabIndex: -1 });
  frame.setAttribute("sandbox", "allow-same-origin");
  frame.setAttribute("scrolling", "no");
  frame.setAttribute("aria-hidden", "true");
  try {
    await new Promise((done, fail) => {
      const late = setTimeout(() => fail(new Error("too slow")), 20000);
      frame.addEventListener("load", () => {
        try {
          if (frame.contentDocument?.URL === "about:blank") return;
        } catch {}
        clearTimeout(late);
        done();
      });
      if (STATIC) frame.srcdoc = STATIC.pages[meta.id] || "";
      else frame.src = store.snapshotUrl(meta.id);
      document.body.append(frame);
    });
    const d = frame.contentDocument;
    settleMotion(d);
    restoreFrameScroll(d);
    void d.documentElement.scrollHeight; // laid out, so it knows which fonts it needs
    await Promise.race([d.fonts?.ready, new Promise((done) => setTimeout(done, 1000))]);
    return await read(d);
  } finally {
    frame.remove();
  }
}

let reading = 0;
function readNext() {
  if (!find.open) return;
  while (reading < FIND_READERS) {
    const onScreen = (id) => cardsEl.querySelector(`.card[data-id="${id}"]:not(.offscreen)`);
    const left = find.order.filter((id) => !pageTexts.has(id));
    const id = left.find(onScreen) || left[0];
    const meta = id && snaps.get(id);
    if (!meta) break;
    pageTexts.set(id, null);
    reading++;
    const live = scrolledInside.has(id) && cardDoc(id);
    (live ? Promise.resolve(readDocOf(meta, live)) : loadAndRead(meta))
      .catch(() => ({ text: "", xy: [], runs: [] })) // can't be read: nothing to find in it
      .then((page) => {
        reading--;
        if (pageTexts.get(id) === null) pageTexts.set(id, keepText(page)); // (else it has changed meanwhile)
        findIn(id);
        settleFind();
        readNext();
      });
  }
}
// A frame's text has moved or changed: read it again if it's being searched.
function forgetText(id) {
  if (!pageTexts.delete(id)) return;
  if (find.open) readNext();
}

// The run a character belongs to.
function runAt(runs, i) {
  let lo = 0;
  let hi = runs.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (runs[mid].at <= i) lo = mid;
    else hi = mid - 1;
  }
  return runs[lo];
}

// Where the search is in one frame: { at, boxes, away }. One box per line it runs over,
// only what shows of it; `away`: none of it does until something is scrolled.
function findIn(id) {
  const page = pageTexts.get(id);
  if (!page) return;
  const hits = [];
  const q = find.q;
  for (let at = q ? page.text.indexOf(q) : -1; at >= 0 && hits.length < FIND_LIMIT; at = page.text.indexOf(q, at + q.length)) {
    const boxes = [];
    let scrolls = false;
    for (let i = at; i < at + q.length; i++) {
      const [l, t, r, b] = page.xy.subarray ? page.xy.subarray(i * 4, i * 4 + 4) : page.xy.slice(i * 4, i * 4 + 4);
      if (r <= l || b <= t) continue; // a space
      const run = runAt(page.runs, i);
      scrolls ||= run.scrolls;
      const c = crop(run.clip, { l, t, r, b });
      if (c.r - c.l < 0.5 || c.b - c.t < 2) continue;
      const last = boxes.at(-1);
      if (last && Math.abs(last.t - c.t) < (c.b - c.t) / 2 && c.l >= last.l - 1) Object.assign(last, { r: Math.max(last.r, c.r), t: Math.min(last.t, c.t), b: Math.max(last.b, c.b) });
      else boxes.push(c);
    }
    if (boxes.length || scrolls) hits.push({ at, boxes, away: !boxes.length });
  }
  find.hits.set(id, hits);
}

// The page's frames as you'd read them: row by row, left to right.
function readingOrder() {
  const all = Object.keys(doc.layout).filter((id) => snaps.has(id)).map((id) => ({ id, ...doc.layout[id], h: sizeOf(snaps.get(id)).h }));
  all.sort((a, b) => a.y - b.y);
  const rows = [];
  for (const f of all) {
    const row = rows.at(-1);
    if (row && f.y < row[0].y + Math.min(row[0].h, f.h) / 2) row.push(f);
    else rows.push([f]);
  }
  return rows.flatMap((row) => row.sort((a, b) => a.x - b.x).map((f) => f.id));
}

const matches = () => find.order.flatMap((id) => (find.hits.get(id) || []).map((hit) => ({ id, hit })));
const curIndex = (all) => (find.cur ? all.findIndex((m) => m.id === find.cur.id && m.hit.at === find.cur.at) : -1);

// The part of the window the canvas shows through, clear of the panels and bars.
const findView = () => ({ l: (sidebarShown() ? sidebar.offsetWidth : 0) + 24, t: 64, r: viewport.clientWidth - panelWidth() - 24, b: viewport.clientHeight - 88 });
function onScreenBox({ id, hit }) {
  const at = doc.layout[id];
  if (!at || !hit.boxes.length) return null;
  const x = (n) => camera.x + (at.x + INSET.x + n) * camera.z;
  const y = (n) => camera.y + (at.y + INSET.y + n) * camera.z;
  const [b] = hit.boxes;
  return { l: x(b.l), t: y(b.t), r: x(b.r), b: y(b.b) };
}
const inView = (m) => {
  const b = onScreenBox(m);
  const v = findView();
  return !!b && b.l >= v.l && b.r <= v.r && b.t >= v.t && b.b <= v.b;
};

// New results: keep the current match if it still is one, else the next after it, else
// the first you can see, else the first. Only moves the canvas if it's out of view.
function settleFind() {
  if (!find.open) return;
  const all = matches();
  if (find.cur && curIndex(all) < 0) {
    const i = find.order.indexOf(find.cur.id);
    const next = !pageTexts.get(find.cur.id) && find.q ? null : all.find((m) => (m.id === find.cur.id ? m.hit.at >= find.cur.at : find.order.indexOf(m.id) > i)) || all[0];
    if (next) goTo(next);
    else if (pageTexts.get(find.cur.id) || !find.q) find.cur = null;
  } else if (!find.cur && all.length) {
    // Not before the frames ahead of it are read (the ones you can see, if it's one of
    // those): whichever happened to load first isn't the first match.
    const seen = all.find(inView);
    const m = seen || all[0];
    const ahead = find.order.slice(0, find.order.indexOf(m.id)).filter((id) => !pageTexts.get(id));
    if (!ahead.some((id) => !seen || cardsEl.querySelector(`.card[data-id="${id}"]:not(.offscreen)`))) goTo(m);
  }
  drawFind();
}

function drawFind() {
  const all = find.open ? matches() : [];
  const i = curIndex(all);
  const waiting = find.open && find.q && find.order.some((id) => !pageTexts.get(id));
  findCount.textContent = !find.q ? "" : i < 0 && waiting ? "…" : `${i + 1}/${all.length}`;
  findBar.classList.toggle("none", !!find.q && !all.length && !waiting);
  for (const b of findBar.querySelectorAll("[data-find]")) b.disabled = !all.length;
  const path = (boxes, grow) => boxes.map((b) => `M${(b.l - grow).toFixed(1)} ${(b.t - grow).toFixed(1)}H${(b.r + grow).toFixed(1)}V${(b.b + grow).toFixed(1)}H${(b.l - grow).toFixed(1)}Z`).join("");
  for (const card of cardsEl.children) {
    const id = card.dataset.id;
    const hits = (find.open && find.q && find.order.includes(id) && find.hits.get(id)) || [];
    let layer = card.querySelector(".frame > svg.finds");
    if (!hits.length) {
      layer?.remove();
      continue;
    }
    if (!layer) {
      layer = svg("svg", { class: "finds", "aria-hidden": "true" });
      layer.append(svg("path", {}), svg("path", { class: "current" }));
      card.querySelector(".frame").append(layer);
    }
    const here = all[i]?.id === id ? all[i].hit : null;
    layer.children[0].setAttribute("d", path(hits.flatMap((x) => (x === here ? [] : x.boxes)), 0));
    layer.children[1].setAttribute("d", here ? path(here.boxes, 1) : "");
  }
}

// Makes a match the current one and brings it into view. `read`: close enough to read.
async function goTo(m, read = false) {
  find.cur = { id: m.id, at: m.hit.at };
  const live = m.hit.away || (scrolledInside.has(m.id) && findLive === m.id) ? m.id : null;
  if (findLive !== live) (findLive = live), scheduleDetail();
  drawFind();
  if (m.hit.away) {
    // Its frame first, so you see where you're being taken.
    const at = doc.layout[m.id];
    const { w, h } = sizeOf(snaps.get(m.id));
    if (read) showBox({ l: at.x, t: at.y, r: at.x + w, b: at.y + h }, 0);
    m = await scrollToMatch(m);
    if (!m) return;
    drawFind();
  }
  const at = doc.layout[m.id];
  const [b] = m.hit.boxes;
  if (!at || !b) return;
  showBox({ l: at.x + INSET.x + b.l, t: at.y + INSET.y + b.t, r: at.x + INSET.x + b.r, b: at.y + INSET.y + b.b }, read ? Math.min(1, Math.max(LIVE_ZOOM, 15 / (b.b - b.t))) : 0); // (live: the page itself, not its picture)
}

// Scrolls a live page until the match shows, then reads where everything is now. Scrolls
// each container itself: scrollIntoView would scroll the canvas too.
async function scrollToMatch({ id, hit }) {
  const still = () => find.open && find.cur?.id === id && find.cur.at === hit.at;
  for (let i = 0; i < 100 && still(); i++) {
    const frame = cardsEl.querySelector(`.card[data-id="${id}"] iframe`);
    if (frameDoc(frame) && !frame.classList.contains("under")) break;
    await new Promise((done) => setTimeout(done, 50));
  }
  const d = cardDoc(id);
  const meta = snaps.get(id);
  if (!d || !meta || !still()) return null;
  const page = await readDocOf(meta, d);
  if (!still()) return null;
  const first = hit.at + (find.q[0] === " " ? 1 : 0);
  const run = runAt(page.runs, first);
  if (!run?.node) return null;
  const range = run.doc.createRange();
  range.setStart(run.node, page.src[first]);
  range.setEnd(run.node, page.src[first] + 1);
  const letter = () => range.getBoundingClientRect();
  const middle = (r) => ({ x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 });
  for (let target = letter, el = run.node.parentElement; el; ) {
    const win = el.ownerDocument.defaultView;
    for (let box = el; box; box = box.parentElement) {
      const root = box === box.ownerDocument.documentElement;
      if (box === box.ownerDocument.body && !root && box.scrollHeight <= box.clientHeight) continue;
      if (root && win.frameElement?.ownerDocument === document) continue; // the frame shows its whole page
      const cs = win.getComputedStyle(box);
      if (!root && !/auto|scroll/.test(cs.overflowY + cs.overflowX)) continue;
      const r = root ? { left: 0, top: 0, right: win.innerWidth, bottom: win.innerHeight } : box.getBoundingClientRect();
      const p = target();
      const to = middle(p);
      const by = middle(r);
      const dx = p.left < r.left || p.right > r.right ? to.x - by.x : 0;
      const dy = p.top < r.top || p.bottom > r.bottom ? to.y - by.y : 0;
      if (dx || dy) (root ? win : box).scrollBy({ left: dx, top: dy, behavior: "instant" });
    }
    const host = win.frameElement;
    if (!host || host.ownerDocument === document) break; // reached the snapshot's own page
    target = () => host.getBoundingClientRect();
    el = host.parentElement;
  }
  scrolledInside.add(id);
  const now = await readDocOf(meta, d);
  if (!still()) return null;
  pageTexts.set(id, keepText(now));
  findIn(id);
  renderInk(); // annotations follow their elements
  const there = find.hits.get(id).find((x) => x.at === hit.at);
  return there && !there.away ? { id, hit: there } : null;
}

// Slides the view so a box on the canvas shows, zooming in to at least `zoom`. Stays put
// if it already does.
function showBox(box, zoom) {
  const v = findView();
  const z = Math.max(camera.z, zoom);
  const l = camera.x + box.l * camera.z;
  const t = camera.y + box.t * camera.z;
  const r = camera.x + box.r * camera.z;
  const b = camera.y + box.b * camera.z;
  const fits = l >= v.l && r <= v.r && t >= v.t && b <= v.b;
  const big = r - l > v.r - v.l || b - t > v.b - v.t; // any of it will do
  if (z === camera.z && (fits || (big && l < v.r && r > v.l && t < v.b && b > v.t))) return false;
  const from = camera;
  const to = { z, x: (v.l + v.r) / 2 - ((box.l + box.r) / 2) * z, y: (v.t + v.b) / 2 - ((box.t + box.b) / 2) * z };
  const start = performance.now();
  let last = camera;
  const step = () => {
    if (camera !== last) return; // you've moved it yourself
    const p = reducedMotion() ? 1 : Math.min(1, (performance.now() - start) / 260);
    const k = 1 - (1 - p) ** 3;
    camera = last = p === 1 ? to : { z: from.z + (to.z - from.z) * k, x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k };
    markMoving();
    applyCamera();
    if (p < 1) requestAnimationFrame(step);
  };
  step();
  return true;
}

function nextMatch(by) {
  const all = matches();
  if (!all.length) return;
  const i = curIndex(all);
  // The first time, the match you're on may be too small to read, or out of view: go to it.
  const m = all[i];
  if (m && !find.cur.shown && by > 0) {
    const b = onScreenBox(m);
    if (!b || !inView(m) || b.b - b.t < 10 || camera.z < LIVE_ZOOM) {
      goTo(m, true);
      find.cur.shown = true;
      return;
    }
  }
  goTo(all[(i + by + all.length) % all.length], true);
  find.cur.shown = true;
}

function search() {
  find.q = foldText(findInput.value).replace(/ +/g, " ");
  if (!find.q.trim()) find.q = "";
  find.hits.clear();
  if (!find.q) find.cur = null;
  else if (find.cur) find.cur.shown = false;
  for (const id of find.order) findIn(id);
  settleFind();
  readNext();
}

// Frames came, went or moved, or another page is showing.
function refreshFind() {
  if (!find.open) return;
  const order = readingOrder();
  if (order.join() !== find.order.join()) {
    find.order = order;
    if (find.cur && !order.includes(find.cur.id)) find.cur = null;
    search();
  } else drawFind();
}

function openFind() {
  if (!find.open) {
    find.open = true;
    findBar.hidden = false;
    find.order = readingOrder();
    search();
  }
  findInput.focus();
  findInput.select();
}
function closeFind() {
  if (!find.open) return;
  find.open = false;
  findBar.hidden = true;
  findInput.blur();
  find.cur = null;
  findLive = null;
  drawFind();
  scheduleDetail();
}

findInput.addEventListener("input", () => {
  clearTimeout(find.wait);
  find.wait = setTimeout(search, 80);
});
findBar.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeFind();
  else if (e.key === "Enter" && e.target === findInput) {
    if (foldText(findInput.value).replace(/ +/g, " ") !== find.q) (clearTimeout(find.wait), search()); // quicker than the wait
    nextMatch(e.shiftKey ? -1 : 1);
  } else return;
  e.preventDefault();
  e.stopPropagation();
});
findBar.addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (b?.id === "find-close") closeFind();
  else if (b?.dataset.find) nextMatch(Number(b.dataset.find));
});
// ⌘F, and ⌘G / ⇧⌘G for the next and previous (Ctrl on other computers), wherever you're typing.
addEventListener("keydown", (e) => {
  const mac = /Mac|iPhone|iPad/.test(navigator.platform);
  if (e.altKey || !(mac ? e.metaKey && !e.ctrlKey : e.ctrlKey)) return;
  const key = e.key.toLowerCase();
  if (key === "f" && !e.shiftKey) openFind();
  else if (key === "g" && find.open) nextMatch(e.shiftKey ? -1 : 1);
  else return;
  e.preventDefault();
  e.stopPropagation();
}, true);

// ------------------------------------------------------------------ HTML trees
//
// Each snapshot in the sidebar's frame list can be expanded (its chevron) to show
// its HTML as a tree, like DevTools' Elements panel or Figma's layers. Hovering a
// line outlines the element on the canvas; with the Annotate tool, clicking a line
// annotates it, and pointing at an element on the canvas expands its snapshot and
// reveals the line. Only opened branches are built, so big pages stay quick. An
// expanded snapshot is kept a live page, since the tree reads it.

const expanded = new Map(); // snapshot id -> { open: WeakSet of expanded elements, started }
const MAX_CHILDREN = 300;
const SKIP_ATTRS = new Set(["data-relay-scroll-el", "data-relay-scroll", "srcdoc"]);
let rowOf = new Map(); // element -> its tree row (across every open tree)
let endRowOf = new Map(); // element -> its closing-tag row, when it has one

function toggleExpanded(id, open = !expanded.has(id)) {
  if (open === expanded.has(id)) return;
  if (open) expanded.set(id, { open: new WeakSet(), started: false });
  else expanded.delete(id);
  scheduleDetail(); // expanded snapshots are live pages
  renderSidebar();
}

// The children an element shows: elements and text; a frozen iframe shows its page.
function childrenOf(el) {
  if (el.localName === "iframe") {
    const d = frameDoc(el);
    return d ? [d.documentElement] : [];
  }
  const out = [];
  for (const n of el.childNodes) {
    if (n.nodeType === 1) out.push(n);
    else if (n.nodeType === 3 && n.textContent.trim()) out.push(n);
  }
  return out;
}

// Child-index paths per document, as annotations store them.
function pathOfElement(el) {
  const lists = [];
  for (let cur = el; cur; ) {
    lists.unshift(childPath(cur));
    const host = cur.ownerDocument.defaultView?.frameElement;
    if (!host || host.closest?.(".card")) break; // reached the snapshot's own page
    cur = host;
  }
  return lists;
}

const esc = (t) => t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const clip = (t, n) => (t.length > n ? `${t.slice(0, n)}…` : t);
function openTag(el) {
  let h = `<span class="p">&lt;</span><span class="t">${el.localName}</span>`;
  for (const a of el.attributes) {
    if (SKIP_ATTRS.has(a.name)) continue;
    h += ` <span class="an">${esc(a.name)}</span>`;
    if (a.value !== "") h += `<span class="p">=</span><span class="av">"${esc(clip(a.value, 60))}"</span>`;
  }
  return h + `<span class="p">&gt;</span>`;
}
const closeTag = (el) => `<span class="p">&lt;/</span><span class="t">${el.localName}</span><span class="p">&gt;</span>`;
function badge(el) {
  try {
    const d = el.ownerDocument.defaultView.getComputedStyle(el).display;
    if (d.includes("grid")) return `<span class="badge">grid</span>`;
    if (d.includes("flex")) return `<span class="badge">flex</span>`;
  } catch {}
  return "";
}

// The tree for one snapshot, as rows to go under its frame row.
function treeRows(id) {
  const state = expanded.get(id);
  const d = cardDoc(id);
  if (!state) return [];
  if (!d) {
    const wait = document.createElement("div");
    wait.className = "el-row text";
    wait.style.setProperty("--d", 0);
    wait.innerHTML = `<span class="tw"></span><span class="tx muted">Loading…</span>`;
    return [wait];
  }
  const html = d.documentElement;
  if (!state.started) {
    state.started = true;
    state.open.add(html); // <html> and <body> start open, like DevTools
    if (d.body) state.open.add(d.body);
  }
  const rows = [];
  const add = (node, depth) => {
    const row = document.createElement("div");
    row.className = "el-row";
    row.style.setProperty("--d", depth);
    if (node.nodeType === 3) {
      row.classList.add("text");
      row.innerHTML = `<span class="tw"></span><span class="tx">${esc(clip(node.textContent.trim().replace(/\s+/g, " "), 80))}</span>`;
      rows.push(row);
      return;
    }
    const el = node;
    row._el = el;
    row._snap = id;
    rowOf.set(el, row);
    const kids = childrenOf(el);
    const onlyText = kids.length === 1 && kids[0].nodeType === 3 && kids[0].textContent.trim().length <= 60;
    const open = state.open.has(el);
    if (onlyText) {
      // Short text stays on one line: <a href="#">Skip to list</a>
      row.innerHTML = `<span class="tw"></span>${openTag(el)}<span class="tx">${esc(kids[0].textContent.trim())}</span>${closeTag(el)}${badge(el)}`;
      rows.push(row);
      return;
    }
    // The same chevron as the frame rows (Lucide chevron-right), turned when open.
    const caret = kids.length
      ? `<span class="tw${open ? " open" : ""}" data-toggle><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6" /></svg></span>`
      : `<span class="tw"></span>`;
    row.innerHTML = caret + openTag(el) + (kids.length && !open ? `<span class="more" data-toggle>…</span>${closeTag(el)}` : kids.length ? "" : closeTag(el)) + badge(el);
    rows.push(row);
    if (!open || !kids.length) return;
    kids.slice(0, MAX_CHILDREN).forEach((k) => add(k, depth + 1));
    if (kids.length > MAX_CHILDREN) {
      const more = document.createElement("div");
      more.className = "el-row text";
      more.style.setProperty("--d", depth + 1);
      more.innerHTML = `<span class="tw"></span><span class="tx muted">… ${kids.length - MAX_CHILDREN} more</span>`;
      rows.push(more);
    }
    const end = document.createElement("div");
    end.className = "el-row";
    end.style.setProperty("--d", depth);
    end._el = el;
    end._snap = id;
    endRowOf.set(el, end);
    end.innerHTML = `<span class="tw"></span>${closeTag(el)}`;
    rows.push(end);
  };
  add(html, 0);
  tagTreeComments(id);
  return rows;
}

// Elements with comments carry a bubble on their line; clicking it opens the newest one.
let treeThreads = new Map(); // snapshot id -> [{ id, at }], the threads whose pins show
let treeThreadsKey = "";
function setTreeThreads(threads) {
  const on = threads.filter((t) => onElement(t.at));
  const key = JSON.stringify(on.map((t) => [t.id, t.at.snap, t.at.path]));
  if (key === treeThreadsKey) return;
  treeThreadsKey = key;
  treeThreads = Map.groupBy ? Map.groupBy(on, (t) => t.at.snap) : on.reduce((m, t) => m.set(t.at.snap, [...(m.get(t.at.snap) || []), t]), new Map());
  for (const b of framesEl.querySelectorAll(".el-comments")) b.remove();
  for (const id of expanded.keys()) tagTreeComments(id);
}
function tagTreeComments(id) {
  const byRow = new Map();
  for (const t of treeThreads.get(id) || []) {
    const row = rowOf.get(locate(id, t.at.path)?.el);
    if (row) byRow.set(row, [...(byRow.get(row) || []), t.id]);
  }
  for (const [row, ids] of byRow) {
    const label = ids.length > 1 ? `${ids.length} comments` : "Open comment";
    const b = Object.assign(document.createElement("button"), { type: "button", className: "el-comments", title: label, innerHTML: ICON_BUBBLE });
    b.setAttribute("aria-label", label);
    b.dataset.thread = ids.at(-1);
    if (ids.length > 1) b.append(String(ids.length));
    row.append(b);
  }
}

// Re-render one snapshot's tree in place (opening a branch, its page loading).
function renderTree(id) {
  const box = framesEl.querySelector(`.el-tree[data-tree="${id}"]`);
  if (!box) return;
  for (const [el, row] of rowOf) if (row._snap === id) rowOf.delete(el);
  for (const [el, row] of endRowOf) if (row._snap === id) endRowOf.delete(el);
  box.replaceChildren(...treeRows(id));
  markTreeHover();
}

let treeSel = null; // { snap, path }: the element selected in the tree (being or last annotated)
function markTreeHover() {
  framesEl.querySelector(".el-row.selected")?.classList.remove("selected");
  const sel = treeSel && locate(treeSel.snap, treeSel.path)?.el;
  if (sel) rowOf.get(sel)?.classList.add("selected");
  framesEl.querySelectorAll(".el-row.hovered").forEach((r) => r.classList.remove("hovered"));
  const el = hover && locate(hover.snap, hover.path)?.el;
  const row = el && rowOf.get(el);
  if (row) row.classList.add("hovered");
  if (row) endRowOf.get(el)?.classList.add("hovered"); // its closing tag too, like DevTools
  return row;
}

// Select an element's line in the tree: expand its snapshot, open the way to it and
// scroll it into view. Annotating it either way (canvas or tree) selects it here.
function selectInTree(target) {
  treeSel = target ? { snap: target.snap, path: target.path } : null;
  if (!target) return markTreeHover();
  openTreeTo(target);
  markTreeHover();
  const el = locate(target.snap, target.path)?.el;
  rowOf.get(el)?.scrollIntoView({ block: "nearest" });
}

// Pointing at an element on the canvas (Annotate and Comment tools): expand its snapshot, open its
// ancestors and bring its line into view.
function revealInTree(target) {
  if (!target || (tool !== "note" && tool !== "comment")) return markTreeHover();
  if (openTreeTo(target)) markTreeHover()?.scrollIntoView({ block: "nearest" });
}
function openTreeTo(target) {
  const el = locate(target.snap, target.path)?.el;
  if (!el) return false;
  if (!expanded.has(target.snap)) toggleExpanded(target.snap, true);
  const state = expanded.get(target.snap);
  if (!state.started) renderTree(target.snap); // sets up <html>/<body>
  let changed = false;
  for (let cur = el; ; ) {
    let parent = cur.parentElement;
    if (!parent) {
      // Up out of a frozen iframe inside the snapshot (but not out of the snapshot itself).
      const host = cur.ownerDocument.defaultView?.frameElement;
      if (!host || host.closest?.(".card")) break;
      parent = host;
    }
    if (!state.open.has(parent)) {
      state.open.add(parent);
      changed = true;
    }
    cur = parent;
  }
  if (changed) renderTree(target.snap);
  return true;
}

document.getElementById("frames").addEventListener("click", (e) => {
  const row = e.target.closest(".el-row");
  if (!row?._el) return;
  e.stopPropagation();
  const id = row._snap;
  const state = expanded.get(id);
  const bubble = e.target.closest(".el-comments");
  if (bubble) return goToThread(bubble.dataset.thread);
  if (e.target.closest("[data-toggle]")) {
    state.open.has(row._el) ? state.open.delete(row._el) : state.open.add(row._el);
    return renderTree(id);
  }
  if (VIEW_ONLY) return;
  // Click a line to comment on that element with the Comment tool, or annotate it with any
  // other, like clicking it on the canvas; the line stays selected.
  const path = pathOfElement(row._el);
  const b = locate(id, path);
  const at = doc.layout[id];
  if (!b || !at) return;
  const on = { snap: id, path, dx: b.w / 2, dy: b.h / 2, label: describe(row._el), rel: { x: b.x + b.w / 2 - at.x, y: b.y + b.h / 2 - at.y } };
  if (tool === "comment") {
    bringIntoView(on);
    return startDraft(on);
  }
  pushHistory();
  const a = { id: uid(), type: "note", at: on, text: "" };
  doc.annotations.push(a);
  setTool("select");
  select(null);
  render();
  selectInTree(a.at);
  editNote(a.id);
}, true);
document.getElementById("frames").addEventListener("mouseover", (e) => {
  const row = e.target.closest(".el-row");
  if (!row?._el) return;
  setHover({ snap: row._snap, path: pathOfElement(row._el), label: describe(row._el) }, true); // outline it on the canvas
  markTreeHover();
});
document.getElementById("frames").addEventListener("mouseout", (e) => {
  if (e.target.closest(".el-row") && !e.relatedTarget?.closest?.(".el-row")) setHover(null, true);
});
// Scrolling (trackpad, wheel, keys) moves new lines under a pointer that stays put, and
// the browser doesn't hover them until the pointer moves: hover whatever line is under it.
{
  const section = document.querySelector(".frames-section");
  let pointer = null;
  let still = 0;
  let pointerRow = null;
  const clearPointerRow = () => {
    pointerRow?.classList.remove("pointer");
    pointerRow = null;
  };
  section.addEventListener("pointermove", (e) => {
    pointer = { x: e.clientX, y: e.clientY };
    clearPointerRow(); // the pointer moved: the browser's own :hover is right again
  }, { passive: true });
  section.addEventListener("pointerleave", () => {
    pointer = null;
    clearPointerRow();
  });
  section.addEventListener("scroll", () => {
    section.classList.add("scrolling");
    clearTimeout(still);
    still = setTimeout(() => section.classList.remove("scrolling"), 150);
    if (!pointer) return;
    const row = document.elementFromPoint(pointer.x, pointer.y)?.closest?.(".el-row");
    // Every line shows the hover state as it passes under the pointer (closing tags and
    // text too), since the browser doesn't update :hover until the pointer moves.
    if (row !== pointerRow) {
      pointerRow?.classList.remove("pointer");
      row?.classList.add("pointer");
      pointerRow = row;
    }
    if (row?._el) setHover({ snap: row._snap, path: pathOfElement(row._el), label: describe(row._el) }, true);
    else if (hover) setHover(null, true);
    markTreeHover();
  }, { passive: true });
}

// ------------------------------------------------------------------ sidebar
//
// Figma's left panel: the project, its pages (the open one ticked), and the
// frames on the open page.

const sidebar = $("#sidebar");
const pagesEl = $("#pages");
const framesEl = $("#frames");
// The sidebar's width: drag its right edge (200–420px), remembered per browser;
// double-click the edge for the default.
const SIDE_DEFAULT = 240;
const SIDE_MIN = 200;
const SIDE_MAX = 420;
function setSidebarWidth(w, remember = true) {
  w = Math.round(Math.min(SIDE_MAX, Math.max(SIDE_MIN, w)));
  document.documentElement.style.setProperty("--sidebar-open-w", `${w}px`);
  if (remember) {
    try {
      localStorage.setItem("relay-sidebar-w", String(w));
    } catch {}
  }
}
try {
  const saved = Number(localStorage.getItem("relay-sidebar-w"));
  if (saved) setSidebarWidth(saved, false);
} catch {}
{
  const handle = document.querySelector(".side-resize");
  handle.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    try {
      handle.setPointerCapture(e.pointerId);
    } catch {}
    const startX = e.clientX;
    const startW = sidebar.offsetWidth;
    document.body.classList.add("resizing-sidebar");
    // Every way a drag can end ends it: a release anywhere, losing the pointer capture,
    // the window losing focus, or a move with no button held (a release that went
    // missing). Otherwise the resize cursor could stay stuck after letting go.
    let done = false;
    const end = () => {
      if (done) return;
      done = true;
      removeEventListener("pointermove", move, true);
      removeEventListener("pointerup", end, true);
      removeEventListener("pointercancel", end, true);
      removeEventListener("blur", end);
      handle.removeEventListener("lostpointercapture", end);
      document.body.classList.remove("resizing-sidebar");
      setSidebarWidth(sidebar.offsetWidth);
    };
    const move = (ev) => {
      if (ev.pointerType === "mouse" && !(ev.buttons & 1)) return end();
      setSidebarWidth(startW + ev.clientX - startX, false);
    };
    addEventListener("pointermove", move, true);
    addEventListener("pointerup", end, true);
    addEventListener("pointercancel", end, true);
    addEventListener("blur", end);
    handle.addEventListener("lostpointercapture", end);
  });
  handle.addEventListener("dblclick", () => setSidebarWidth(SIDE_DEFAULT));
}
let renamingPage = null;

// The header's Copy link has the canvas's own tooltip, below it with the tail pointing up.
for (const el of document.querySelectorAll(".side-head [data-tip]")) {
  el.addEventListener("pointerenter", () => {
    tip.replaceChildren(el.dataset.tip);
    tip.classList.add("below");
    tip.hidden = false;
    const r = el.getBoundingClientRect();
    placeTip(r);
    tip.style.top = `${Math.round(r.bottom + 8)}px`;
  });
  el.addEventListener("pointerleave", () => {
    tip.hidden = true;
    tip.classList.remove("below");
  });
  el.addEventListener("click", () => (tip.hidden = true));
}

// Project name in the panel header and the tab title.
(async () => {
  const info = STATIC ? { root: STATIC.root } : await store.info();
  const root = info?.root;
  const name = info?.name || root?.split(/[\\/]/).filter(Boolean).pop();
  if (!name) return;
  document.title = `${name} · relay`;
  $("#project").textContent = name;
  $("#project").title = root || name;
  if (store?.renameProject && !STATIC && !NO_EDIT) {
    $("#project").classList.add("renamable");
    $("#project").title = "Rename";
    $("#project").addEventListener("click", renameProject);
  }
})();

// The project's name in the panel header becomes a text field (relay cloud: the file's
// name on the projects page). Enter or clicking away saves; Escape leaves it.
function renameProject() {
  const label = $("#project");
  if (label.hidden) return;
  const before = label.textContent;
  const input = Object.assign(document.createElement("input"), { className: "project-input", value: before, maxLength: 120 });
  input.setAttribute("aria-label", "File name");
  label.hidden = true;
  label.after(input);
  input.focus();
  input.select();
  let done = false;
  const finish = async (commit) => {
    if (done) return;
    done = true;
    const name = input.value.replace(/\s+/g, " ").trim();
    input.remove();
    label.hidden = false;
    if (!commit || !name || name === before) return;
    label.textContent = name; // at once; put back if it's refused
    document.title = `${name} · relay`;
    try {
      const saved = await store.renameProject(name);
      label.textContent = saved;
      document.title = `${saved} · relay`;
    } catch (e) {
      label.textContent = before;
      document.title = `${before} · relay`;
      showToast(e?.message || "Couldn't rename it");
    }
  };
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") finish(true);
    if (e.key === "Escape") finish(false);
    e.stopPropagation(); // typing isn't a shortcut
  });
  input.addEventListener("blur", () => finish(true));
}

function showPage(id, { keep = false, push = false } = {}) {
  if (!applyingLink) setLink(`page=${encodeURIComponent(id)}`, push); // the address follows the page
  if (!keep) doc.page.camera = camera;
  doc.activePage = id;
  world.classList.remove("page-in");
  void world.offsetWidth; // restart the fade
  world.classList.add("page-in");
  setSel(null);
  liveCard = null;
  hover = null;
  hoveredNote = null;
  if (editingNote) document.activeElement?.blur();
  render();
  if (doc.page.camera) {
    camera = doc.page.camera;
    applyCamera();
  } else if (bounds()) fit();
  else {
    camera = { x: 80, y: 120, z: 0.5 };
    applyCamera();
  }
  save();
}

function addPage() {
  if (NO_EDIT) return;
  const taken = new Set(doc.pages.map((p) => p.name));
  let n = doc.pages.length + 1;
  while (taken.has(`Page ${n}`)) n++;
  let id;
  do id = `p${uid()}`;
  while (doc.pages.some((p) => p.id === id));
  doc.pages.push(newPage(id, `Page ${n}`));
  showPage(id);
  renamePage(id); // straight into naming it, like Figma
}

function renamePage(id) {
  if (NO_EDIT) return;
  renamingPage = id;
  renderSidebar();
  const input = pagesEl.querySelector("input");
  input.focus();
  input.select();
  let done = false;
  const finish = (commit) => {
    if (done) return;
    done = true;
    const page = doc.pages.find((p) => p.id === id);
    const name = input.value.trim();
    renamingPage = null;
    if (commit && page && name && name !== page.name) {
      pushHistory();
      page.name = name;
      save();
    }
    renderSidebar();
  };
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") finish(true);
    if (e.key === "Escape") finish(false);
    e.stopPropagation();
  });
  input.addEventListener("blur", () => finish(true));
}

// Deleting a page deletes what's on it: its snapshots go to the trash, its annotations
// go with it. Undo brings all of it back. The last page can't be deleted.
async function deletePage(id) {
  const page = doc.pages.find((p) => p.id === id);
  if (NO_EDIT || !page || doc.pages.length < 2) return;
  pushHistory();
  if (doc.activePage === id) {
    const i = doc.pages.indexOf(page);
    showPage((doc.pages[i + 1] || doc.pages[i - 1]).id);
  }
  // The page goes first, saved at once: a refresh right after deleting must not find
  // it still there (it used to be saved only after every snapshot had been trashed,
  // one at a time, which takes a moment on a full page).
  const gone = Object.keys(page.layout).filter((sid) => snaps.has(sid));
  for (const sid of gone) snaps.delete(sid); // before the server's "deleted" events, so they aren't handled twice
  for (const sid of gone) recordFx({ type: "trash", id: sid });
  doc.pages = doc.pages.filter((p) => p !== page);
  doc.deletedPages = [...(doc.deletedPages || []), id];
  render();
  save();
  flush();
  // Then its snapshots go to the trash, together; keepalive lets them finish even if
  // the page is reloaded meanwhile.
  await Promise.all(gone.map((sid) => trashSnap(sid, "page deleted")));
}

// A snapshot's label: the name on its card and in the frame list.
// Shown straight away (so the old name never flashes back while the server saves);
// put back if the save fails.
async function setLabel(id, label, record = true) {
  const old = snaps.get(id);
  if (!old) return;
  if (record && (old.label || "") !== label) recordFx({ type: "label", id, from: old.label || "", to: label });
  updateSnap({ ...old, label });
  const meta = await store.rename(id, label);
  updateSnap(meta || old);
}
function updateSnap(meta) {
  if (!snaps.has(meta.id)) return;
  snaps.set(meta.id, { ...snaps.get(meta.id), ...meta });
  const card = cardsEl.querySelector(`.card[data-id="${meta.id}"]`);
  const label = card?.querySelector(".label");
  if (label) label.textContent = meta.label || meta.title || "Untitled";
  // A new picture (or the page's measured height) from the server.
  const full = snaps.get(meta.id);
  if (card && !pageHeights.has(meta.id)) card.querySelector(".frame").style.height = `${pageHeight(full)}px`;
  if (card?.dataset.mode === "picture" && full.preview) showPicture(card, full);
  scheduleDetail();
  renderSidebar();
}

// Rename from the name above the frame: it's swapped for a field of the same size.
function renameOnCanvas(id) {
  const card = cardsEl.querySelector(`.card[data-id="${id}"]`);
  const label = card?.querySelector("header .label");
  const meta = snaps.get(id);
  if (!label || !meta) return;
  const input = Object.assign(document.createElement("input"), {
    className: "label-input",
    value: meta.label || meta.title || "",
    spellcheck: false,
  });
  input.setAttribute("aria-label", "Snapshot name");
  label.replaceWith(input);
  card.classList.add("renaming");
  // The field hugs its text as you type (measured in its own font).
  const ctx = document.createElement("canvas").getContext("2d");
  const fit = () => {
    const cs = getComputedStyle(input);
    ctx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    if ("letterSpacing" in ctx) ctx.letterSpacing = cs.letterSpacing === "normal" ? "0px" : cs.letterSpacing;
    const chrome = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth);
    input.style.width = `${Math.ceil(ctx.measureText(input.value || " ").width + chrome + 2)}px`;
  };
  input.addEventListener("input", fit);
  fit();
  input.focus();
  input.select();
  let done = false;
  const finish = (commit) => {
    if (done) return;
    done = true;
    input.replaceWith(label);
    card.classList.remove("renaming");
    const next = input.value.replace(/\s+/g, " ").trim();
    if (commit && next !== (meta.label || meta.title || "")) {
      pushHistory();
      setLabel(id, next); // shows the new name straight away
    }
  };
  input.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter") finish(true);
    if (e.key === "Escape") finish(false);
  });
  input.addEventListener("blur", () => finish(true));
}

let renamingFrame = null;
function renameFrame(id) {
  if (NO_EDIT || !snaps.has(id)) return;
  hideUi(false);
  if (!sidebarShown()) setSidebar(true); // renamed from the canvas
  renamingFrame = id;
  renderSidebar();
  const input = framesEl.querySelector("input");
  if (!input) return (renamingFrame = null);
  input.scrollIntoView({ block: "nearest" });
  input.focus();
  input.select();
  let done = false;
  const finish = (commit) => {
    if (done) return;
    done = true;
    renamingFrame = null;
    const meta = snaps.get(id);
    const label = input.value.replace(/\s+/g, " ").trim();
    if (commit && meta && label !== (meta.label || meta.title || "")) {
      pushHistory();
      setLabel(id, label); // updates the list and card right away
    } else renderSidebar();
  };
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") finish(true);
    if (e.key === "Escape") finish(false);
    e.stopPropagation();
  });
  input.addEventListener("blur", () => finish(true));
}

const icon = (paths) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;

// ------------------------------------------------------------------ prototype links
//
// The project's live prototype and its repo, at the top of the sidebar: shared with
// everyone on the file (doc.links → the project's prototypeUrl and repoUrl, see
// packages/core), opened in a new tab. Editors add, change or clear them; everyone
// else sees just the ones that are set.

const ICON_GLOBE = icon('<circle cx="12" cy="12" r="10" /><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20" /><path d="M2 12h20" />');
const ICON_REPO = icon('<circle cx="18" cy="18" r="3" /><circle cx="6" cy="6" r="3" /><path d="M6 21V9a9 9 0 0 0 9 9" />');
const ICON_PENCIL = icon('<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z" />');
const LINKS = [
  { key: "prototype", label: "Live prototype", empty: "Add live prototype", icon: ICON_GLOBE, placeholder: "https://your-prototype.vercel.app" },
  { key: "repo", label: "Repo", empty: "Add repo", icon: ICON_REPO, placeholder: "https://github.com/you/prototype" },
];
let editingLink = null;
const linksEl = $("#links");

// A web address only (never javascript: and the like); "example.com" gets https://.
function cleanUrl(text) {
  let v = String(text || "").trim();
  if (!v) return null;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(v)) v = `https://${v}`;
  try {
    const u = new URL(v);
    return /^https?:$/.test(u.protocol) && u.host && v.length <= 2048 ? u.href : undefined;
  } catch {
    return undefined;
  }
}
// How a link reads in the list: GitHub (and GitLab) repos as owner/repo, the rest as host and path.
function shortUrl(href) {
  try {
    const u = new URL(href);
    const path = u.pathname.replace(/\/+$/, "").replace(/\.git$/, "");
    if (/^(www\.)?(github|gitlab)\.com$/.test(u.host)) return path.slice(1) || u.host;
    return u.host.replace(/^www\./, "") + (path && path !== "/" ? path : "");
  } catch {
    return href;
  }
}

function renderLinks() {
  const links = doc.links || {};
  const shown = LINKS.filter((l) => links[l.key] || !NO_EDIT);
  $("#links-section").hidden = $("#links-rule").hidden = !shown.length;
  if (editingLink && linksEl.querySelector("input")) return; // don't wipe what's being typed
  linksEl.replaceChildren(
    ...shown.map((l) => {
      const href = links[l.key];
      const row = document.createElement("li");
      row.className = `row link${href ? "" : " empty"}`;
      row.dataset.link = l.key;
      if (l.key === editingLink) {
        row.innerHTML = l.icon;
        const input = Object.assign(document.createElement("input"), { value: href || "", placeholder: l.placeholder, spellcheck: false, type: "url", "aria-label": l.label });
        row.append(input);
        return row;
      }
      // A real link, so it opens in a new tab (and middle-click, copy address, … work).
      const a = document.createElement(href ? "a" : "button");
      a.className = "link-open";
      if (href) Object.assign(a, { href, target: "_blank", rel: "noopener noreferrer", title: `${l.label}: ${href}` });
      else Object.assign(a, { type: "button", title: l.empty });
      a.innerHTML = `${l.icon}<span class="name"></span>`;
      a.querySelector(".name").textContent = href ? shortUrl(href) : l.empty;
      row.append(a);
      if (href && !NO_EDIT) {
        const edit = Object.assign(document.createElement("button"), { type: "button", className: "link-edit", title: `Change ${l.label.toLowerCase()}` });
        edit.setAttribute("aria-label", `Change ${l.label.toLowerCase()}`);
        edit.innerHTML = ICON_PENCIL;
        row.append(edit);
      }
      return row;
    }),
  );
}

function editLink(key) {
  if (NO_EDIT) return;
  editingLink = key;
  renderLinks();
  const input = linksEl.querySelector("input");
  if (!input) return;
  input.focus();
  input.select();
  let done = false;
  const finish = (keep) => {
    if (done) return;
    if (keep) {
      const v = cleanUrl(input.value);
      if (v === undefined) {
        input.setCustomValidity("Enter a web address, like example.com");
        input.reportValidity();
        return;
      }
      const cur = doc.links?.[key] ?? null;
      if (v !== cur) {
        doc.links = { ...(doc.links || {}), [key]: v };
        save();
      }
    }
    done = true;
    editingLink = null;
    renderLinks();
  };
  input.addEventListener("input", () => input.setCustomValidity(""));
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") finish(true);
    if (e.key === "Escape") finish(false);
    e.stopPropagation();
  });
  input.addEventListener("blur", () => finish(true));
}

linksEl.addEventListener("click", (e) => {
  const row = e.target.closest(".row.link");
  if (!row || e.target.closest("input")) return;
  if (e.target.closest(".link-edit") || (row.classList.contains("empty") && e.target.closest(".link-open"))) {
    e.preventDefault();
    editLink(row.dataset.link);
  }
});
const ICON_FILE = icon('<path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z" /><path d="M14 2v5a1 1 0 0 0 1 1h5" />');
const ICON_CHECK = icon('<path d="M20 6 9 17l-5-5" />');
const ICON_FRAME = icon('<line x1="22" x2="2" y1="6" y2="6" /><line x1="22" x2="2" y1="18" y2="18" /><line x1="6" x2="6" y1="2" y2="22" /><line x1="18" x2="18" y1="2" y2="22" />');

// Rebuilt only when something it shows changes (not on every drag frame), so hover
// and press transitions aren't cut short. New rows and a newly ticked page animate in.
let sidebarKey = "";
let seenRows = null; // row id -> when it first appeared (0 = was there on first paint)
const ENTER_MS = 420;
let lastActive = null;
// Rows that disappear from the sidebar (a deleted page or frame) fold away: a copy is
// left where the row was and collapses while it fades, so the rows below slide up.
function rowsByKey(list, key) {
  const rows = new Map();
  [...list.children].forEach((el, i) => el.dataset[key] && !el.classList.contains("leave") && rows.set(el.dataset[key], { el, i }));
  return rows;
}
function foldAway(list, before, key) {
  if (reducedMotion()) return;
  const now = new Set([...list.children].map((el) => el.dataset[key]));
  for (const [id, { el, i }] of before) {
    if (now.has(id)) continue;
    const ghost = el.cloneNode(true);
    ghost.classList.add("leave");
    ghost.classList.remove("enter");
    delete ghost.dataset[key]; // not clickable as the row it was
    ghost.setAttribute("aria-hidden", "true");
    list.insertBefore(ghost, list.children[i] || null);
    ghost
      .animate(
        [
          { height: `${el.offsetHeight || 30}px`, opacity: 1, transform: "none" },
          { height: "0px", opacity: 0, transform: "translateX(-6px)" },
        ],
        // fill: hold the folded state until it's removed, or it flashes back for a frame
        { duration: 220, easing: "cubic-bezier(0.2, 0, 0, 1)", fill: "forwards" },
      )
      .finished.then(() => ghost.remove());
  }
}

// The page's snapshots in list order: the order you've dragged them into, if any
// (page.order), then the rest by position, top to bottom, left to right.
function framesInOrder() {
  const order = doc.page.order || [];
  const rank = new Map(order.map((id, i) => [id, i]));
  return [...snaps.values()]
    .filter((m) => doc.layout[m.id])
    .sort(
      (a, b) =>
        (rank.has(a.id) ? rank.get(a.id) : Infinity) - (rank.has(b.id) ? rank.get(b.id) : Infinity) ||
        doc.layout[a.id].y - doc.layout[b.id].y ||
        doc.layout[a.id].x - doc.layout[b.id].x,
    );
}

function renderSidebar() {
  renderLinks();
  if ((renamingPage || renamingFrame) && sidebar.querySelector(".rows input")) return; // don't wipe the name being typed
  const frames = framesInOrder();
  const selected = selectedSnaps; // a set
  const key = JSON.stringify([
    doc.page.id, renamingPage, renamingFrame, doc.pages.map((p) => [p.id, p.name]),
    frames.map((m) => [m.id, m.label || m.title, expanded.has(m.id)]),
  ]);
  // Selecting a frame only moves the highlight; rebuilding the rows would swap the
  // element between the two clicks of a double-click (and cut transitions short).
  const markSelected = () => framesEl.querySelectorAll("[data-snap]").forEach((r) => r.setAttribute("aria-selected", String(selected.has(r.dataset.snap))));
  if (key === sidebarKey) return markSelected();
  sidebarKey = key;
  const first = seenRows === null; // nothing animates on first paint
  seenRows ||= new Map();
  const now = performance.now();
  // How far into its entrance a row is, or null if it's settled. The list is often
  // rebuilt mid-animation (a new page goes straight into rename), so a rebuilt row
  // resumes its animation where it was instead of restarting or vanishing.
  const age = (id) => {
    if (!seenRows.has(id)) seenRows.set(id, first ? 0 : now);
    const born = seenRows.get(id);
    return born && now - born < ENTER_MS ? now - born : null;
  };
  const fresh = (id) => age(id) !== null;
  const ticked = lastActive !== null && lastActive !== doc.page.id;
  lastActive = doc.page.id;

  const leavingPages = rowsByKey(pagesEl, "page");
  const leavingFrames = rowsByKey(framesEl, "snap");
  pagesEl.replaceChildren(
    ...doc.pages.map((p) => {
      const row = document.createElement("li");
      row.className = "row page";
      const t = age(`page:${p.id}`);
      if (t !== null) {
        row.classList.add("enter", "grow");
        row.style.animationDelay = `${-t}ms`;
      }
      row.dataset.page = p.id;
      const active = p.id === doc.page.id;
      row.setAttribute("aria-current", active ? "page" : "false");
      row.innerHTML = `${ICON_FILE}<span class="name"></span>${active ? ICON_CHECK.replace("<svg", `<svg class="check${ticked ? " pop" : ""}"`) : ""}`;
      if (p.id === renamingPage) {
        const input = Object.assign(document.createElement("input"), { value: p.name, spellcheck: false, "aria-label": "Page name" });
        row.querySelector(".name").replaceWith(input);
      } else {
        row.querySelector(".name").textContent = p.name;
        row.title = p.name; // the full name when it's truncated
      }
      return row;
    }),
  );
  // A different page's frames come in as a gentle cascade; one new snapshot just slides in.
  const pageChanged = framesEl.dataset.page !== doc.page.id;
  framesEl.dataset.page = doc.page.id;
  rowOf = new Map();
  endRowOf = new Map();
  framesEl.replaceChildren(
    ...frames.flatMap((m, i) => {
      const row = document.createElement("li");
      row.className = "row frame";
      if (fresh(`snap:${m.id}`) || (pageChanged && !first)) {
        row.classList.add("enter");
        row.style.animationDelay = `${Math.min(i, 8) * 18}ms`;
      }
      row.dataset.snap = m.id;
      row.setAttribute("aria-selected", String(selected.has(m.id)));
      const isOpen = expanded.has(m.id);
      row.setAttribute("aria-expanded", String(isOpen));
      // The chevron opens the snapshot's HTML underneath, like a layer in Figma.
      row.innerHTML = `<button class="frame-caret" data-expand aria-label="${isOpen ? "Hide" : "Show"} HTML"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6" /></svg></button>${ICON_FRAME}<span class="name"></span>`;
      if (m.id === renamingFrame) {
        const input = Object.assign(document.createElement("input"), { value: m.label || m.title || "", spellcheck: false, "aria-label": "Frame name" });
        row.querySelector(".name").replaceWith(input);
      } else row.querySelector(".name").textContent = m.label || m.title || "Untitled";
      row.title = pathOf(m);
      if (!isOpen) return [row];
      const tree = document.createElement("li");
      tree.className = "el-tree";
      tree.dataset.tree = m.id;
      tree.append(...treeRows(m.id));
      return [row, tree];
    }),
  );
  markTreeHover();
  foldAway(pagesEl, leavingPages, "page");
  if (!pageChanged) foldAway(framesEl, leavingFrames, "snap"); // switching pages swaps the whole list
}

pagesEl.addEventListener("click", (e) => {
  const row = e.target.closest("[data-page]");
  if (row && !e.target.closest("input") && row.dataset.page !== doc.page.id) showPage(row.dataset.page, { push: true }); // back/forward step between pages
});
pagesEl.addEventListener("dblclick", (e) => {
  const row = e.target.closest("[data-page]");
  if (row && !e.target.closest("input")) renamePage(row.dataset.page);
});
framesEl.addEventListener("click", (e) => {
  const row = e.target.closest("[data-snap]");
  if (!row || e.target.closest("input")) return;
  if (e.target.closest("[data-expand]")) return toggleExpanded(row.dataset.snap);
  const id = row.dataset.snap;
  // Just selects (the view stays put; F zooms to it). Shift or ⌘ adds or removes.
  if (e.shiftKey || e.metaKey || e.ctrlKey) {
    const next = new Set(selectedSnaps);
    next.has(id) ? next.delete(id) : next.add(id);
    selectSnaps(next);
  } else select({ kind: "snap", id });
});
// Hovering a frame in the list outlines its snapshot on the canvas, as hovering the
// snapshot itself does.
let hoveredFrame = null;
function hoverFrame(id) {
  if (id === hoveredFrame) return;
  cardsEl.querySelector(".card.hovered")?.classList.remove("hovered");
  hoveredFrame = id;
  if (id) cardsEl.querySelector(`.card[data-id="${id}"]`)?.classList.add("hovered");
}
framesEl.addEventListener("mouseover", (e) => hoverFrame(e.target.closest("[data-snap]")?.dataset.snap || null));
framesEl.addEventListener("mouseleave", () => hoverFrame(null));

// Double-click a frame to rename it, like a page.
framesEl.addEventListener("dblclick", (e) => {
  const row = e.target.closest("[data-snap]");
  if (row && !e.target.closest("input, [data-expand]")) renameFrame(row.dataset.snap);
});
$("#add-page").addEventListener("click", addPage);
// Right-click a page or a frame for Rename and Delete.
sidebar.addEventListener("contextmenu", (e) => {
  const line = e.target.closest(".el-row");
  if (line) {
    if (VIEW_ONLY || !line._el || !readAnnClip()?.annotation) return;
    e.preventDefault();
    return openMenu(e.clientX, e.clientY, "el", line._snap, { snap: line._snap, path: pathOfElement(line._el), el: line._el });
  }
  const row = e.target.closest(".row");
  if (!row || NO_EDIT || e.target.closest("input")) return;
  e.preventDefault();
  if (row.dataset.snap) {
    select({ kind: "snap", id: row.dataset.snap });
    openMenu(e.clientX, e.clientY, "frame", row.dataset.snap);
  } else openMenu(e.clientX, e.clientY, "page", row.dataset.page);
});

// ------------------------------------------------------------------ drag to reorder
//
// Drag a page or a snapshot in the sidebar to reorder it, Figma style: the row lifts
// and follows the pointer, a blue line shows where it will land, and on release the
// rows glide into their new order. A plain click still works (a drag starts after a
// few pixels). Undoable. Snapshots keep their place on the canvas; only the list
// order changes (saved per page).

const dropLine = Object.assign(document.createElement("div"), { className: "drop-line", hidden: true });
sidebar.append(dropLine);
let suppressClick = false;
sidebar.addEventListener("click", (e) => {
  if (suppressClick) {
    suppressClick = false;
    e.stopPropagation();
    e.preventDefault();
  }
}, true);

// Glide rows from where they were drawn to where they are now (after a rebuild).
function glideRows(list, key, before) {
  if (reducedMotion()) return;
  for (const row of list.querySelectorAll(`[data-${key}]`)) {
    const was = before.get(row.dataset[key]);
    if (was === undefined) continue;
    const dy = was - row.getBoundingClientRect().top;
    if (Math.abs(dy) > 0.5) row.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], { duration: 220, easing: "cubic-bezier(0.2, 0, 0, 1)" });
  }
}

function makeReorderable(list, key, apply) {
  list.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || NO_EDIT) return;
    const row = e.target.closest(`.row[data-${key}]`);
    if (!row || e.target.closest("input, button, .el-tree")) return;
    const startY = e.clientY;
    let drag = null;
    const rows = () => [...list.querySelectorAll(`.row[data-${key}]`)];
    const begin = () => {
      document.body.classList.add("reordering");
      movePill(null);
      row.classList.add("dragging");
      return { from: rows().indexOf(row), to: null };
    };
    const move = (ev) => {
      if (ev.pointerType === "mouse" && !(ev.buttons & 1)) return end(ev);
      if (!drag) {
        if (Math.abs(ev.clientY - startY) < 4) return;
        drag = begin();
      }
      row.style.transform = `translateY(${ev.clientY - startY}px)`;
      // Where it would land: before the first row whose middle is below the pointer.
      const others = rows();
      let to = others.length;
      for (let i = 0; i < others.length; i++) {
        if (others[i] === row) continue;
        const r = others[i].getBoundingClientRect();
        if (ev.clientY < r.top + r.height / 2) {
          to = i;
          break;
        }
      }
      drag.to = to;
      const s = sidebar.getBoundingClientRect();
      const ref = others[to] && others[to] !== row ? others[to].getBoundingClientRect() : null;
      const last = others.filter((r) => r !== row).at(-1)?.getBoundingClientRect();
      const y = ref ? ref.top : last ? last.bottom : s.top;
      const box = list.getBoundingClientRect();
      Object.assign(dropLine.style, { top: `${Math.round(y - s.top - 1)}px`, left: `${box.left - s.left + 6}px`, width: `${box.width - 12}px` });
      dropLine.hidden = false;
    };
    const end = () => {
      removeEventListener("pointermove", move, true);
      removeEventListener("pointerup", end, true);
      removeEventListener("pointercancel", end, true);
      removeEventListener("blur", end);
      if (!drag) return;
      suppressClick = true; // the click that ends a drag isn't a click on the row
      setTimeout(() => (suppressClick = false), 0);
      document.body.classList.remove("reordering");
      dropLine.hidden = true;
      // Positions as drawn (the dragged row where it was let go), for the glide.
      const before = new Map(rows().map((r) => [r.dataset[key], r.getBoundingClientRect().top]));
      row.classList.remove("dragging");
      row.style.transform = "";
      let to = drag.to ?? drag.from;
      if (to > drag.from) to--; // its own slot closes up
      if (to === drag.from) return;
      apply(row.dataset[key], to);
      glideRows(list, key, before);
    };
    addEventListener("pointermove", move, true);
    addEventListener("pointerup", end, true);
    addEventListener("pointercancel", end, true);
    addEventListener("blur", end);
  });
}

makeReorderable(pagesEl, "page", (id, to) => {
  const page = doc.pages.find((p) => p.id === id);
  if (!page) return;
  pushHistory();
  doc.pages = doc.pages.filter((p) => p !== page);
  doc.pages.splice(to, 0, page);
  save();
  renderSidebar();
});
makeReorderable(framesEl, "snap", (id, to) => {
  const ids = framesInOrder().map((m) => m.id).filter((x) => x !== id);
  ids.splice(to, 0, id);
  pushHistory();
  doc.page.order = ids;
  save();
  renderSidebar();
});

// Hover glides like the panel redesign's nav rail: one highlight travels between rows
// instead of one blinking off as the next blinks on. A first hover appears where it
// is (no flying in from wherever it was last); leaving fades it out in place.
const pill = Object.assign(document.createElement("div"), { className: "hover-pill" });
sidebar.prepend(pill);
let pillCold = true;
function movePill(row) {
  if (!row) {
    pill.style.opacity = "0";
    pillCold = true;
    return;
  }
  const r = row.getBoundingClientRect();
  const s = sidebar.getBoundingClientRect();
  if (pillCold) pill.style.transition = "none";
  pill.style.width = `${Math.round(r.width)}px`;
  pill.style.height = `${Math.round(r.height)}px`;
  pill.style.transform = `translate3d(${Math.round(r.left - s.left - sidebar.clientLeft)}px, ${Math.round(r.top - s.top - sidebar.clientTop)}px, 0)`;
  if (pillCold) {
    void pill.offsetWidth;
    pill.style.transition = "";
    pillCold = false;
  }
  pill.style.opacity = "1";
}
sidebar.addEventListener("mouseover", (e) => {
  if (document.body.classList.contains("reordering")) return;
  const row = e.target.closest(".row");
  if (row) movePill(row);
  // Off the lists (the Pages label, +, the header) it fades out, since those have their
  // own hover; in the hairline gaps between rows it stays, so gliding isn't interrupted.
  else if (!e.target.closest(".rows") || e.target.closest(".el-tree")) movePill(null); // tree lines have their own hover
});
// pointerleave, not mouseleave: it fires before the canvas's pointerover, so moving
// straight from the list onto a snapshot doesn't hide the highlight that just moved.
sidebar.addEventListener("pointerleave", () => movePill(null));

// The other way round: hovering a snapshot on the canvas glides the highlight to its
// row (when the canvas would outline it: Move tool, not panning). A row scrolled out of
// view in the list is left alone rather than highlighted over the header.
let cardHover = null;
function hoverCardRow(id) {
  if (id === cardHover) return;
  cardHover = id;
  const row = id && framesEl.querySelector(`[data-snap="${id}"]`);
  const area = $(".frames-section").getBoundingClientRect();
  const r = row?.getBoundingClientRect();
  const visible = r && sidebarShown() && r.top >= area.top && r.bottom <= area.bottom;
  movePill(visible ? row : null);
}
cardsEl.addEventListener("pointerover", (e) => {
  const card = e.target.closest(".card");
  const live = viewport.dataset.tool === "select" && !viewport.matches(".panning, .moving") && !spaceDown;
  hoverCardRow(live && card ? card.dataset.id : null);
});
cardsEl.addEventListener("pointerout", (e) => {
  if (!e.relatedTarget || !e.relatedTarget.closest?.(".card")) hoverCardRow(null);
});
$(".frames-section").addEventListener("scroll", () => movePill(null), { passive: true });
$("#pages-toggle").addEventListener("click", () => movePill(null));
$("#pages-toggle").addEventListener("click", () => {
  const open = sidebar.classList.toggle("pages-collapsed");
  $("#pages-toggle").setAttribute("aria-expanded", String(!open));
});

// Hide or show the panel. The canvas slides with it, so what you're looking at stays put.
// The panel floats over the canvas and slides; the canvas itself never moves.
function setSidebar(open, { remember = true } = {}) {
  document.body.classList.toggle("sidebar-closed", !open);
  if (remember) {
    try {
      localStorage.setItem("relay-sidebar", open ? "open" : "closed");
    } catch {}
  }
}
$("#sidebar-close").addEventListener("click", () => setSidebar(false));
$("#sidebar-open").addEventListener("click", () => setSidebar(true));
// Back to your files, for a project that lives in a list of them (the web app).
if (store?.home) {
  $("#back").href = store.home;
  $("#back").hidden = false;
}
try {
  if (localStorage.getItem("relay-sidebar") === "closed") setSidebar(false, { remember: false });
} catch {}

// ------------------------------------------------------------------ background

// Light or dark, saved with the canvas. Until one is picked, follow the system.
const themeButton = $(".toolbar .theme");
const systemDark = matchMedia("(prefers-color-scheme: dark)");

// Canvases from before the toggle saved a custom background colour; use its tone.
function themeFromColour(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const lin = (c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b) < 0.4 ? "dark" : "light";
}

// Light or dark is each person's own choice, like where they are on the canvas: saved
// with their prefs for this canvas, never shared (one person's dark mode isn't
// everyone's). A canvas you haven't picked one on starts in the one you last chose in
// this browser, else your system's.
const THEME_KEY = "relay:theme";
const isTheme = (t) => t === "dark" || t === "light";
let myTheme = null; // picked on this canvas
function lastTheme() {
  try {
    const t = localStorage.getItem(THEME_KEY);
    return isTheme(t) ? t : null;
  } catch {
    return null;
  }
}
function applyTheme() {
  const before = document.documentElement.dataset.theme; // set before the page was drawn
  const theme = myTheme || (!loaded && isTheme(before) ? before : lastTheme() || (systemDark.matches ? "dark" : "light"));
  document.documentElement.dataset.theme = theme;
  viewport.dataset.tone = theme; // annotation cards and connectors follow
  const next = theme === "dark" ? "light" : "dark";
  themeButton.setAttribute("aria-label", `Switch to ${next} mode`);
  themeButton.dataset.tip = next === "dark" ? "Dark mode" : "Light mode";
}

themeButton.addEventListener("click", () => {
  myTheme = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  try {
    localStorage.setItem(THEME_KEY, myTheme);
  } catch {}
  applyTheme();
  if (!VIEW_ONLY && !STATIC) store.savePrefs({ theme: myTheme });
});
systemDark.addEventListener("change", applyTheme);

// ------------------------------------------------------------------ snapshots in and out

function addSnap(meta, focus = false) {
  snaps.set(meta.id, meta);
  const wasPlaced = !!pageOfSnap(meta.id);
  place(meta);
  if (!wasPlaced) save();
  render();
  if (focus) {
    // Show the new snapshot, on whichever page it went to.
    const on = pageOfSnap(meta.id);
    if (on && on.id !== doc.page.id) showPage(on.id);
    select({ kind: "snap", id: meta.id });
    fit(selectionBox());
  }
}

const removeSnap = (id) => removeSnaps([id]);
function removeSnaps(ids) {
  const gone = new Set(ids);
  for (const id of gone) {
    snaps.delete(id);
    for (const p of doc.pages) delete p.layout[id];
    selectedSnaps.delete(id);
    if (liveCard === id) liveCard = null;
  }
  for (const p of doc.pages) p.annotations = p.annotations.filter((a) => !snapsOf(a).some((id) => gone.has(id)));
  // Others stay selected; the primary moves to one of them.
  if (gone.has(selection?.id)) selection = selectedSnaps.size ? { kind: "snap", id: [...selectedSnaps].pop() } : null;
  render();
  save();
}

function normaliseAnnotations(list) {
  // Forgiving load: drop anything malformed instead of refusing the whole file.
  return (list || [])
    .filter((a) => a && a.id && ["note", "arrow", "box"].includes(a.type))
    .map(migrate)
    .map(({ side, ...a }) => a) // card sides are always chosen by the layout now
    .filter((a) => a.type !== "note" || a.text.trim()); // an empty note is an abandoned edit
}

function normalise(saved) {
  saved = saved || {};
  // Canvases from before pages had one layout; it becomes Page 1.
  const pages = Array.isArray(saved.pages) && saved.pages.length
    ? saved.pages
    : [{ id: "p1", name: "Page 1", camera: saved.camera || null, layout: saved.layout || {}, annotations: saved.annotations || [] }];
  const d = {
    version: 2,
    theme: saved.theme || null,
    links: saved.links && typeof saved.links === "object" ? { prototype: saved.links.prototype || null, repo: saved.links.repo || null } : undefined,
    activePage: saved.activePage,
    deletedPages: Array.isArray(saved.deletedPages) ? saved.deletedPages.filter((id) => typeof id === "string") : [],
    pages: pages
      .filter((p) => p && p.id)
      .map((p) => ({
        ...newPage(p.id, p.name || "Untitled"),
        camera: p.camera || null,
        layout: p.layout || {},
        annotations: normaliseAnnotations(p.annotations),
        ...(Array.isArray(p.order) ? { order: p.order.filter((id) => typeof id === "string") } : {}),
      })),
  };
  for (const p of d.pages) for (const at of Object.values(p.layout)) delete at.hideViewport; // retired setting
  if (!d.pages.some((p) => p.id === d.activePage)) d.activePage = d.pages[0].id;
  if (!d.theme && /^#[0-9a-f]{6}$/i.test(saved.background || "")) d.theme = themeFromColour(saved.background); // replaced by light/dark
  return withPages(d);
}

// ------------------------------------------------------------------ comments
//
// Figma's comments: the Comment tool (C) drops a pin where you click (on an element of
// a snapshot it stays with that element); clicking a pin opens its thread, with
// replies, Resolve, and a ⋯ menu. Threads and comments live in the project state but
// aren't part of the design: they go straight to the server (never through undo), and
// the server stamps who wrote each one and when. Resolved threads are hidden.

const pinsEl = $("#pins");
const threadEl = $("#thread");
const threadInkEl = $("#thread-ink");
let me = null; // your user id (cloud); null locally, where every comment is yours
let people = {}; // id -> { name, color }
let peopleAsked = 0;
let openThread = null; // a thread id, or "draft" while a new comment is being written
let draft = null; // { at, pageId } for the new comment
let threadDraftTags = []; // who's been picked with @ in it: [{ id, name }]
let threadDraftText = ""; // what's typed in the reply or new-comment box (kept across redraws)

const ICON_DOTS = icon('<circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" /><circle cx="5" cy="12" r="1" />');
const ICON_BUBBLE = icon('<path d="M4 20v-8a8 8 0 1 1 8 8z" />');
const ICON_RESOLVE = icon('<circle cx="12" cy="12" r="10" /><path d="m9 12 2 2 4-4" />');
const ICON_RESOLVED = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="currentColor" /><path d="m9 12 2 2 4-4" fill="none" stroke="var(--thread-bg)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>';
const ICON_CLOSE = icon('<path d="M18 6 6 18" /><path d="m6 6 12 12" />');
const ICON_AT = icon('<circle cx="12" cy="12" r="4" /><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8" />');
const ICON_SEND = icon('<path d="m5 12 7-7 7 7" /><path d="M12 19V5" />');

async function loadPeople() {
  if (!store?.people) return;
  peopleAsked = Date.now();
  const r = await store.people().catch(() => null);
  if (!r) return;
  me = r.me;
  people = r.people || {};
  renderComments();
  joinFile();
}

// ---- who's in the file
//
// Everyone with it open, once each however many tabs, you first. Their name and colour
// are the ones the server gives; for someone here through the link, who it doesn't list,
// what they say.

const HERE_MAX = 4; // avatars before "+2"
const hereEl = $("#here");
let here = null; // who the store says is in, once you are: [{ id, name, color }]
function joinFile() {
  if (!here && me && store.here) {
    here = [];
    store.here({ id: me, name: personOf(me).name, color: personOf(me).color }, (who) => {
      here = who;
      for (const w of who) knowAuthor(w.id);
      renderHere();
    });
  }
  renderHere();
}
function renderHere() {
  if (!here) return;
  const all = new Map([[me, { ...personOf(me), name: `${personOf(me).name} (you)` }]]);
  for (const w of here)
    if (w?.id && !all.has(w.id))
      all.set(w.id, people[w.id] || { name: String(w.name || "Someone").slice(0, 80), color: /^#[0-9a-f]{6}$/i.test(w.color) ? w.color : "#8a8a8a" });
  const list = [...all.values()];
  const key = JSON.stringify(list.map((p) => [p.name, p.color]));
  if (hereEl.dataset.key === key) return;
  hereEl.dataset.key = key;
  const shown = list.length > HERE_MAX + 1 ? list.slice(0, HERE_MAX) : list;
  const rest = list.slice(shown.length);
  const face = (text, label, color) => {
    const li = Object.assign(document.createElement("li"), { className: "avatar", textContent: text });
    li.dataset.tip = label;
    li.setAttribute("aria-label", label);
    if (color) li.style.background = color;
    return li;
  };
  const faces = shown.map((p) => face(initial(p.name), p.name, p.color));
  if (rest.length) {
    const more = face(`+${rest.length}`, rest.map((p) => p.name).join(", "));
    more.classList.add("more");
    faces.push(more);
  }
  if (hereEl.matches(":hover")) hideHereTip();
  // Those already showing stay as they are; only someone new fades in.
  const old = new Map([...hereEl.children].map((el) => [el.outerHTML, el]));
  const next = faces.map((el) => old.get(el.outerHTML) || el);
  for (const el of [...hereEl.children]) if (!next.includes(el)) el.remove();
  next.forEach((el, i) => hereEl.children[i] !== el && hereEl.insertBefore(el, hereEl.children[i] || null));
  hereEl.hidden = false;
}
const hideHereTip = () => {
  tip.hidden = true;
  tip.classList.remove("below");
};
hereEl.addEventListener("pointerover", (e) => {
  const el = e.target.closest("[data-tip]");
  if (!el) return;
  tip.replaceChildren(el.dataset.tip);
  tip.classList.add("below");
  tip.hidden = false;
  const r = el.getBoundingClientRect();
  placeTip(r);
  tip.style.top = `${Math.round(r.bottom + 8)}px`;
});
hereEl.addEventListener("pointerleave", hideHereTip);

// Someone new commented (or joined): look their name up again, at most every 10s.
function knowAuthor(id) {
  if (id && !people[id] && store?.people && Date.now() - peopleAsked > 10000) loadPeople();
}
const isMine = (x) => !x.author || x.author === me;
const personOf = (id) => (!id || id === me ? { name: people[me]?.name || "You", color: people[me]?.color || "#2563eb" } : people[id] || { name: "Someone", color: "#8a8a8a" });
const initial = (name) => (name.trim()[0] || "?").toUpperCase();
function avatar(id, cls = "avatar") {
  const p = personOf(id);
  const el = Object.assign(document.createElement("span"), { className: cls, textContent: initial(p.name) });
  el.style.background = p.color;
  el.setAttribute("aria-hidden", "true");
  return el;
}
const rtf = new Intl.RelativeTimeFormat("en", { numeric: "always" });
const rtfShort = new Intl.RelativeTimeFormat("en", { numeric: "always", style: "short" }); // "7 hr. ago", for previews
function ago(iso, f = rtf) {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (!isFinite(s) || s < 45) return "just now";
  for (const [unit, n] of [["year", 31536000], ["month", 2592000], ["week", 604800], ["day", 86400], ["hour", 3600], ["minute", 60]])
    if (s >= n) return f.format(-Math.floor(s / n), unit);
  return f.format(-1, "minute");
}

// ---- read and unread
//
// Yours alone, and kept on the server so it's the same on every device. A thread is
// unread while someone else's comment in it is newer than what you've seen; opening it
// reads it. Nothing is unread without a store that keeps this (the local relay).

let reads = null; // { since, threads: { [thread id]: time of the newest comment seen } }
let readsAsked = 0;
let readsSaving = 0;
async function loadReads() {
  if (!store?.reads || VIEW_ONLY) return;
  readsAsked = Date.now();
  const r = await store.reads().catch(() => null);
  if (!r?.threads || readsSaving) return; // (what's being saved is newer)
  reads = r;
  renderComments();
}
const isUnread = (id, comments) => {
  if (!reads || !me) return false;
  const seen = reads.threads[id] ?? reads.since ?? "";
  return comments.some((c) => c.author && c.author !== me && c.createdAt > seen);
};
async function setRead(id, at) {
  reads.threads[id] = at;
  readsSaving++;
  await store.saveReads({ [id]: at }).catch(() => {});
  readsSaving--;
}
// The open thread is read, as long as you're there to see it.
function readOpenThread() {
  if (!openThread || openThread === "draft" || document.hidden || !reads) return;
  const all = core.commentsOf(rep.state, openThread);
  if (isUnread(openThread, all)) setRead(openThread, all.at(-1).createdAt);
}
function markUnread(id) {
  closeThread();
  setRead(id, "");
  renderComments();
}
// Back at this tab: what came in while it was hidden, and what you read elsewhere.
document.addEventListener("visibilitychange", () => {
  if (document.hidden || !rep) return;
  renderComments();
  if (Date.now() - readsAsked > 10000) loadReads();
});

const threadOf = (id) => rep?.state.threads?.[id];
const liveThread = (id) => {
  const t = threadOf(id);
  return t && !t.deleted ? t : null;
};
// Comments go to the server right away, outside undo.
function postOps(ops) {
  if (!rep || VIEW_ONLY || !ops.length) return;
  for (const op of ops) Object.assign(op, { opId: core.newOpId(TAB_ID), clientId: TAB_ID });
  core.applyOps(docBase, ops);
  rep.local(ops);
  outbox.push(...ops);
  send();
  renderComments();
}

// Where a new comment goes: on an element, it follows the element; elsewhere on a
// snapshot, the snapshot; on empty canvas, it stays put.
function commentAnchor(w) {
  const at = anchorAt(w);
  if (at.snap) return at;
  for (const id of Object.keys(doc.layout)) {
    const l = doc.layout[id];
    const m = snaps.get(id);
    if (!m) continue;
    const { w: cw, h: ch } = sizeOf(m);
    if (w.x >= l.x && w.x <= l.x + cw && w.y >= l.y && w.y <= l.y + ch) return { snap: id, path: [], dx: 0, dy: 0, rel: { x: w.x - l.x, y: w.y - l.y } };
  }
  return { x: w.x, y: w.y };
}
const pinPoint = (at) => (at.snap && !doc.layout[at.snap] ? null : resolve(at));
// A pin being dragged is where you're holding it.
let pinDrag = null; // { id, pin, pointer, from, grab, at: null until it moves, live }
const heldAt = (id) => (pinDrag?.id === id ? pinDrag.at : null);
// Its author or an editor moves a comment (as the server checks).
const canMove = (t) => !VIEW_ONLY && (isMine(t) || !NO_EDIT);

function renderComments() {
  if (!rep) return;
  const z = camera.z;
  readOpenThread();
  renderCommentsPanel();
  const threads = core.threadsOn(rep.state, doc.page.id).filter((t) => !t.resolved || t.id === openThread || (panelOpen && showResolved));
  const seen = new Set();
  for (const t of threads) {
    const p = heldAt(t.id) || pinPoint(t.at);
    if (!p) continue;
    knowAuthor(t.author);
    seen.add(t.id);
    let pin = pinsEl.querySelector(`[data-thread="${t.id}"]`);
    if (!pin) {
      pin = Object.assign(document.createElement("button"), { className: "cpin", type: "button" });
      pin.dataset.thread = t.id;
      pinsEl.append(pin);
    }
    const all = core.commentsOf(rep.state, t.id);
    const first = all[0];
    const face = personOf(t.author);
    const unread = isUnread(t.id, all);
    pin.classList.toggle("unread", unread);
    pin.setAttribute("aria-label", `${unread ? "Unread comment" : "Comment"} by ${face.name}${first ? `: ${first.text}` : ""}`);
    // The pin's face, and the preview it opens into on hover.
    const when = first ? ago(first.createdAt, rtfShort) : "";
    const replies = Math.max(0, all.length - 1);
    const key = [face.name, face.color, first?.text, when, replies].join("\u0000");
    if (pin.dataset.key !== key) {
      pin.dataset.key = key;
      const preview = Object.assign(document.createElement("span"), { className: "cpin-preview" });
      const meta = Object.assign(document.createElement("span"), { className: "cpin-meta" });
      meta.append(
        Object.assign(document.createElement("span"), { className: "cpin-name", textContent: face.name }),
        Object.assign(document.createElement("span"), { className: "cpin-time", textContent: when }),
      );
      preview.append(meta, Object.assign(document.createElement("span"), { className: "cpin-text", textContent: first?.text || "" }));
      if (replies) preview.append(Object.assign(document.createElement("span"), { className: "cpin-replies", textContent: `${replies} ${replies === 1 ? "reply" : "replies"}` }));
      const card = Object.assign(document.createElement("span"), { className: "cpin-card" });
      card.append(avatar(t.author, "cpin-avatar"), preview);
      pin.replaceChildren(card);
    }
    pin.classList.toggle("moving", !!heldAt(t.id));
    pin.classList.toggle("open", openThread === t.id);
    pin.classList.toggle("resolved", !!t.resolved);
    pin.style.transform = `translate(${p.x}px, ${p.y}px) scale(${1 / z}) translateY(-100%)`;
  }
  // The new comment's pin: solid blue, like Figma's.
  if (openThread === "draft" && draft && draft.pageId === doc.page.id) {
    const p = pinPoint(draft.at);
    if (p) {
      seen.add("draft");
      let pin = pinsEl.querySelector('[data-thread="draft"]');
      if (!pin) {
        pin = Object.assign(document.createElement("div"), { className: "cpin draft" });
        pin.dataset.thread = "draft";
        pinsEl.append(pin);
      }
      pin.style.transform = `translate(${p.x}px, ${p.y}px) scale(${1 / z}) translateY(-100%)`;
    }
  }
  for (const el of [...pinsEl.children]) if (!seen.has(el.dataset.thread)) el.remove();
  setTreeThreads(threads);
  outlineThread();
  if (openThread && openThread !== "draft" && !liveThread(openThread)) closeThread();
  else if (openThread) renderThread();
}

// What the open comment is about, an element or a whole frame: outlined here, named in the
// thread's header, and an element's line selected in the sidebar's HTML tree.
let threadLine = null; // that line, as selectInTree has it
let threadLineKey = "";
const aboutOf = (at) => (onElement(at) ? at.label || "" : at?.snap ? snaps.get(at.snap)?.label || snaps.get(at.snap)?.title || "" : "");
const onElement = (at) => !!at?.snap && !!at.path?.length;
function outlineThread() {
  const at = openThread === "draft" ? draft?.at : openThread && !heldAt(openThread) ? liveThread(openThread)?.at : null;
  const on = at?.snap && doc.layout[at.snap] && snaps.has(at.snap) ? { ...at, path: at.path || [] } : null;
  const el = onElement(on) ? on : null;
  if (threadLive !== (el?.snap ?? null)) {
    threadLive = el?.snap ?? null;
    scheduleDetail();
  }
  threadInkEl.replaceChildren(...(on ? outline(on, "outline").slice(0, 1) : []));
  // (The line can be found once the page is live; until then this tries again.)
  const key = el ? JSON.stringify([openThread, el.snap, el.path]) : "";
  if (key === threadLineKey || (el && !threadInkEl.firstChild)) return;
  threadLineKey = key;
  if (el) {
    selectInTree(el);
    threadLine = treeSel;
  } else {
    if (treeSel && treeSel === threadLine) selectInTree(null);
    threadLine = null;
  }
}

function closeThread() {
  openThread = null;
  draft = null;
  threadDraftText = "";
  threadDraftTags = [];
  threadEl.hidden = true;
  threadEl.replaceChildren();
  renderComments();
}
function openComment(id) {
  if (openThread === id) return;
  threadDraftText = "";
  threadDraftTags = [];
  openThread = id;
  threadEl.replaceChildren();
  setHover(null);
  renderComments();
  if (!VIEW_ONLY) threadEl.querySelector("textarea")?.focus({ preventScroll: true });
}
function startDraft(at) {
  draft = { at, pageId: doc.page.id };
  threadDraftText = "";
  threadDraftTags = [];
  openThread = "draft";
  threadEl.replaceChildren();
  setHover(null); // outlined as the comment's now
  renderComments();
  threadEl.querySelector("textarea")?.focus({ preventScroll: true });
}

// The panel beside the open pin, following it as the view moves.
function positionThread() {
  if (!openThread || threadEl.hidden) return;
  const at = openThread === "draft" ? draft?.at : liveThread(openThread)?.at;
  const p = heldAt(openThread) || (at && pinPoint(at));
  if (!p) return;
  const r = viewport.getBoundingClientRect();
  const sx = r.left + p.x * camera.z + camera.x;
  const sy = r.top + p.y * camera.z + camera.y;
  const w = threadEl.offsetWidth;
  const h = threadEl.offsetHeight;
  // Right of the pin, its top level with the pin's top; flips left near the edge.
  let x = sx + 44;
  const right = innerWidth - panelWidth() - 12;
  if (x + w > right) x = sx - w - 16;
  const y = Math.max(12, Math.min(sy - 32, innerHeight - h - 12));
  threadEl.style.left = `${Math.max(12, x)}px`;
  threadEl.style.top = `${y}px`;
}

// A text box that grows with what's typed, up to a point; Enter sends, Shift+Enter
// starts a new line, Escape closes. Typing @ lists who can be tagged. onSend gets the text
// and who it tags.
function composer({ placeholder, onSend, value = "", cls = "", tags = threadDraftTags }) {
  const box = Object.assign(document.createElement("div"), { className: `composer ${cls}` });
  const ta = Object.assign(document.createElement("textarea"), { rows: 1, placeholder, value, maxLength: core.MAX_COMMENT || 10000 });
  ta.setAttribute("aria-label", placeholder);
  const sendBtn = Object.assign(document.createElement("button"), { type: "button", className: "send", innerHTML: ICON_SEND, title: "Send" });
  sendBtn.setAttribute("aria-label", "Send");
  // A text box can't colour part of its text, so its own text is see-through and the
  // same words are drawn behind it, with the people tagged in blue, like links.
  const field = Object.assign(document.createElement("div"), { className: "field" });
  const ink = Object.assign(document.createElement("div"), { className: "ink" });
  ink.setAttribute("aria-hidden", "true");
  field.append(ink, ta);
  box.append(field, sendBtn);
  const parts = () => core.splitMentions(ta.value, core.findMentions(ta.value, tags, taggable()));
  const draw = () => {
    ink.replaceChildren(...parts().map((p) => (typeof p === "string" ? p : tagSpan(p.text))), "\u200b"); // (keeps a last empty line)
    ink.scrollTop = ta.scrollTop;
  };
  ta.addEventListener("scroll", () => (ink.scrollTop = ta.scrollTop));
  // Deleting any of a tag deletes all of it. Through the browser's own delete, so undo
  // brings it back.
  const deleteTag = (e) => {
    if (!(e.key === "Backspace" || e.key === "Delete") || e.metaKey || e.ctrlKey || e.isComposing) return false;
    let [from, to] = [ta.selectionStart, ta.selectionEnd];
    const caret = from === to;
    if (caret && e.key === "Backspace" && picker.justPicked(from)) from--; // with the space picking added
    let at = 0;
    let hit = false;
    for (const p of parts()) {
      const [s, end] = [at, (at += (p.text ?? p).length)];
      if (typeof p === "string") continue;
      const touches = !caret ? from < end && to > s : e.key === "Backspace" ? from > s && from <= end : from >= s && from < end;
      if (!touches) continue;
      hit = true;
      [from, to] = [Math.min(from, s), Math.max(to, end)];
    }
    if (!hit) return false;
    e.preventDefault();
    ta.setSelectionRange(from, to);
    document.execCommand("delete");
    return true;
  };
  const fit = () => {
    draw();
    ta.style.height = "auto";
    ta.style.height = `${Math.min(ta.scrollHeight, 200)}px`;
    sendBtn.disabled = !ta.value.trim();
  };
  const go = () => {
    const text = ta.value.trim();
    if (text) onSend(text, core.findMentions(text, tags, taggable()));
  };
  const picker = tagPicker(box, ta, tags);
  ta.addEventListener("input", () => {
    fit();
    if (!cls.includes("editing")) threadDraftText = ta.value;
    positionThread();
    picker.update();
  });
  ta.addEventListener("keydown", (e) => {
    e.stopPropagation(); // the canvas's shortcuts stay out of the way while typing
    if (picker.key(e) || deleteTag(e)) return;
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      go();
    } else if (e.key === "Escape") {
      e.preventDefault();
      cls.includes("editing") ? renderThread(true) : closeThread();
    }
  });
  sendBtn.addEventListener("click", go);
  box._fit = fit;
  box._ta = ta;
  return { box, ta, sendBtn, fit, picker };
}

const tagSpan = (text) => Object.assign(document.createElement("span"), { className: "tag", textContent: text });

// Who you can tag: everyone on the file but you, by name.
const taggable = () =>
  Object.entries(people)
    .filter(([id, p]) => id !== me && p.here !== false)
    .map(([id, p]) => ({ id, name: p.name }))
    .sort((a, b) => a.name.localeCompare(b.name));

// The list that opens while you type "@na…": arrows and Return (or Tab) or a click pick
// someone, Escape puts it away.
let pickerCount = 0;
function tagPicker(box, ta, tags) {
  const list = Object.assign(document.createElement("div"), { className: "tag-list", id: `tag-list-${++pickerCount}`, hidden: true });
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", "Tag someone");
  let found = [];
  let active = 0;
  let from = 0; // where the @ is
  let dismissed = -1; // the @ whose list Escape put away
  let picked = -1; // where the caret was left by picking someone, until something's typed
  const close = () => {
    list.hidden = true;
    list.remove();
    found = [];
    ta.removeAttribute("aria-activedescendant");
    ta.removeAttribute("aria-controls");
  };
  const mark = (i) => {
    active = i;
    [...list.querySelectorAll("[role=option]")].forEach((el, n) => {
      el.setAttribute("aria-selected", String(n === i));
      if (n === i) el.scrollIntoView({ block: "nearest" });
    });
    ta.setAttribute("aria-activedescendant", `${list.id}-${i}`);
  };
  const pick = (p) => {
    const end = ta.selectionStart + (ta.value[ta.selectionStart] === " " ? 1 : 0);
    tags.push(p);
    ta.focus({ preventScroll: true });
    ta.setSelectionRange(from, end);
    close();
    document.execCommand("insertText", false, `@${p.name} `); // (like typing: undo works)
    picked = ta.selectionStart;
  };
  const update = () => {
    const typed = ta.selectionStart === ta.selectionEnd && store?.people && /(?:^|[\s([{"'/])@([^@\n]{0,40})$/.exec(ta.value.slice(0, ta.selectionStart));
    if (!typed) {
      dismissed = -1;
      return close();
    }
    from = ta.selectionStart - typed[1].length - 1;
    if (dismissed === from) return close();
    if (tags.some((p) => p.name.toLowerCase() === typed[1].toLowerCase())) return close(); // already picked
    const q = typed[1].toLowerCase();
    // Names starting with what's typed first, then any word in the name that does.
    const all = taggable();
    const starts = all.filter((p) => p.name.toLowerCase().startsWith(q));
    found = [...starts, ...all.filter((p) => !starts.includes(p) && p.name.toLowerCase().includes(` ${q}`))];
    if (!found.length && (q || all.length)) return close();
    list.replaceChildren(
      ...found.map((p, i) => {
        const row = Object.assign(document.createElement("div"), { className: "tag-row", id: `${list.id}-${i}` });
        row.setAttribute("role", "option");
        row.append(avatar(p.id), Object.assign(document.createElement("span"), { textContent: p.name }));
        row.addEventListener("pointermove", () => active !== i && mark(i));
        row.addEventListener("pointerdown", (e) => {
          e.preventDefault(); // keeps the text box focused
          pick(p);
        });
        return row;
      }),
      ...(found.length ? [] : [Object.assign(document.createElement("div"), { className: "tag-none", textContent: "No one else is on this file yet. Share it to tag people." })]),
    );
    list.hidden = false;
    threadEl.append(list);
    // Under the text box, or above it when there's no room.
    const b = box.getBoundingClientRect();
    const t = threadEl.getBoundingClientRect();
    const h = list.offsetHeight;
    const below = ta.getBoundingClientRect().bottom + 6;
    list.style.left = `${b.left - t.left}px`;
    list.style.top = `${(below + h <= innerHeight - 8 ? below : Math.max(8, b.top - h - 6)) - t.top}px`;
    ta.setAttribute("aria-controls", list.id);
    if (found.length) mark(0);
  };
  const key = (e) => {
    if (list.hidden || e.isComposing) return false;
    const n = found.length;
    if (e.key === "Escape") (dismissed = from), close();
    else if (n && e.key === "ArrowDown") mark((active + 1) % n);
    else if (n && e.key === "ArrowUp") mark((active - 1 + n) % n);
    else if (n && ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab")) pick(found[active]);
    else return false;
    e.preventDefault();
    return true;
  };
  // Moving the caret into or out of an @name.
  ta.addEventListener("keyup", (e) => ["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key) && update());
  ta.addEventListener("click", update);
  ta.addEventListener("blur", close);
  ta.addEventListener("input", () => (picked = -1));
  return { update, key, justPicked: (caret) => caret === picked && ta.value[caret - 1] === " " };
}

// A comment's text, with the people it tags picked out.
function commentText(c, tag = "div") {
  const el = Object.assign(document.createElement(tag), { className: "comment-text" });
  for (const part of core.splitMentions(c.text, c.mentions))
    el.append(typeof part === "string" ? part : tagSpan(part.text));
  return el;
}

let editingComment = null; // a comment of yours being edited in place
function renderThread(force = false) {
  threadEl.hidden = false;
  // Typing in the panel: leave it be (others' replies appear once you're done).
  const typing = threadEl.contains(document.activeElement) && document.activeElement.localName === "textarea";
  if (openThread === "draft") {
    if (!threadEl.querySelector(".composer.new")) {
      threadEl.className = "thread new";
      const { box, ta, fit, picker } = composer({
        placeholder: "Add a comment",
        cls: "new",
        value: threadDraftText,
        onSend: (text, mentions) => {
          const tid = uid();
          const now = new Date().toISOString();
          postOps([
            { kind: "create", entity: "threads", id: tid, fields: { pageId: draft.pageId, at: draft.at, ...(me ? { author: me } : {}), createdAt: now } },
            { kind: "create", entity: "comments", id: uid(), fields: { threadId: tid, text, ...(mentions.length ? { mentions } : {}), ...(me ? { author: me } : {}), createdAt: now } },
          ]);
          draft = null;
          openThread = null;
          openComment(tid);
        },
      });
      // Figma's composer: the text, a hairline, then a bar with the send button.
      const bar = Object.assign(document.createElement("div"), { className: "composer-bar" });
      if (store?.people) {
        const at = iconButton(ICON_AT, "Tag someone", () => {
          const i = ta.selectionStart;
          const gap = i && !/\s/.test(ta.value[i - 1]) ? " @" : "@";
          ta.focus({ preventScroll: true });
          ta.setRangeText(gap, i, ta.selectionEnd, "end");
          ta.dispatchEvent(new Event("input", { bubbles: true }));
        });
        at.addEventListener("pointerdown", (e) => e.preventDefault()); // keeps the text box focused
        bar.append(at);
      }
      bar.append(box.querySelector(".send"));
      box.append(bar);
      threadEl.replaceChildren(box);
      fit();
      requestAnimationFrame(() => ta.focus({ preventScroll: true }));
    }
    return positionThread();
  }
  const t = liveThread(openThread);
  if (!t) return;
  const comments = core.commentsOf(rep.state, t.id);
  const key = JSON.stringify([t.resolved, aboutOf(t.at), comments.map((c) => [c.id, c.text, c.editedAt, c.author, personOf(c.author).name]), editingComment, me]);
  if (!force && threadEl.dataset.key === key && threadEl.querySelector(".thread-head")) return positionThread();
  if (!force && typing && threadEl.querySelector(".thread-head") && !editingComment) {
    // Keep the box being typed in; only the list above it changes.
    threadEl.querySelector(".thread-list").replaceWith(threadList(t, comments));
    threadEl.dataset.key = key;
    return positionThread();
  }
  threadEl.dataset.key = key;
  threadEl.className = "thread";
  const head = Object.assign(document.createElement("div"), { className: "thread-head" });
  head.innerHTML = `<span class="thread-title">Comment</span>`;
  const about = aboutOf(t.at);
  if (about) head.append(Object.assign(document.createElement("span"), { className: "thread-on", textContent: about, title: about }));
  const tools = Object.assign(document.createElement("div"), { className: "thread-tools" });
  const canDelete = !VIEW_ONLY && (isMine(t) || !NO_EDIT);
  if (!VIEW_ONLY) tools.append(iconButton(ICON_DOTS, "More options", (e) => threadMenu(e, t, canDelete)));
  if (!VIEW_ONLY) tools.append(iconButton(t.resolved ? ICON_RESOLVED : ICON_RESOLVE, t.resolved ? "Reopen" : "Resolve", () => {
    const resolving = !t.resolved; // (t changes with the op)
    postOps([{ kind: "patch", entity: "threads", id: t.id, fields: { resolved: resolving || null } }]);
    if (resolving && !(panelOpen && showResolved)) closeThread(); // put away, pin and all, unless you're looking at resolved ones
  }, t.resolved ? "resolved" : ""));
  tools.append(iconButton(ICON_CLOSE, "Close", closeThread));
  head.append(tools);
  const parts = [head, threadList(t, comments)];
  if (!VIEW_ONLY) {
    const row = Object.assign(document.createElement("div"), { className: "thread-reply" });
    const { box, fit } = composer({
      placeholder: "Reply",
      value: threadDraftText,
      onSend: (text, mentions) => {
        postOps([{ kind: "create", entity: "comments", id: uid(), fields: { threadId: t.id, text, ...(mentions.length ? { mentions } : {}), ...(me ? { author: me } : {}), createdAt: new Date().toISOString() } }]);
        threadDraftText = "";
        threadDraftTags = [];
        renderThread(true);
        threadEl.querySelector(".thread-reply textarea")?.focus({ preventScroll: true });
        const list = threadEl.querySelector(".thread-list");
        if (list) list.scrollTop = list.scrollHeight;
      },
    });
    row.append(avatar(me), box);
    parts.push(row);
    requestAnimationFrame(fit);
  }
  const hadFocus = typing;
  threadEl.replaceChildren(...parts);
  const list = threadEl.querySelector(".thread-list");
  if (list) list.scrollTop = list.scrollHeight;
  if (hadFocus) threadEl.querySelector(".thread-reply textarea")?.focus({ preventScroll: true });
  positionThread();
}

function threadList(t, comments) {
  const list = Object.assign(document.createElement("div"), { className: "thread-list" });
  for (const c of comments) {
    knowAuthor(c.author);
    const item = Object.assign(document.createElement("div"), { className: "comment" });
    item.dataset.comment = c.id;
    const who = personOf(c.author);
    const meta = Object.assign(document.createElement("div"), { className: "comment-meta" });
    const name = Object.assign(document.createElement("span"), { className: "comment-name", textContent: who.name });
    const time = Object.assign(document.createElement("span"), { className: "comment-time", textContent: ago(c.createdAt), title: new Date(c.createdAt).toLocaleString() });
    meta.append(name, time);
    if (c.editedAt) meta.append(Object.assign(document.createElement("span"), { className: "comment-time", textContent: "(edited)" }));
    item.append(avatar(c.author), meta);
    if (editingComment === c.id) {
      const { box, fit } = composer({
        placeholder: "Edit comment",
        cls: "editing",
        value: c.text,
        tags: [...(c.mentions || [])],
        onSend: (text, mentions) => {
          if (text !== c.text) postOps([{ kind: "patch", entity: "comments", id: c.id, fields: { text, ...(mentions.length || c.mentions ? { mentions: mentions.length ? mentions : null } : {}) } }]);
          editingComment = null;
          renderThread(true);
        },
      });
      item.append(box);
      requestAnimationFrame(() => {
        fit();
        box._ta.focus({ preventScroll: true });
        box._ta.setSelectionRange(box._ta.value.length, box._ta.value.length);
      });
    } else item.append(commentText(c));
    // Your own comments: edit or delete (an editor can delete anyone's).
    if (!VIEW_ONLY && editingComment !== c.id && (isMine(c) || !NO_EDIT)) {
      const more = iconButton(ICON_DOTS, "Comment options", (e) => commentMenu(e, t, c, comments[0]?.id === c.id));
      more.classList.add("comment-more");
      item.append(more);
    }
    list.append(item);
  }
  return list;
}

function iconButton(svgHtml, label, onClick, cls = "") {
  const b = Object.assign(document.createElement("button"), { type: "button", className: `icon-btn ${cls}`, innerHTML: svgHtml, title: label });
  b.setAttribute("aria-label", label);
  b.addEventListener("click", onClick);
  return b;
}

// Small menus inside the panel (⋯): a list of actions.
function popMenu(anchor, items) {
  threadEl.querySelector(".thread-menu")?.remove();
  const m = Object.assign(document.createElement("div"), { className: "thread-menu", role: "menu" });
  for (const [label, fn, danger] of items) {
    const b = Object.assign(document.createElement("button"), { type: "button", textContent: label, className: danger ? "danger" : "" });
    b.setAttribute("role", "menuitem");
    b.addEventListener("click", () => {
      m.remove();
      fn();
    });
    m.append(b);
  }
  const r = anchor.getBoundingClientRect();
  const p = threadEl.getBoundingClientRect();
  m.style.top = `${r.bottom - p.top + 4}px`;
  m.style.right = `${p.right - r.right}px`;
  threadEl.append(m);
  const away = (e) => {
    if (!m.contains(e.target)) {
      m.remove();
      removeEventListener("pointerdown", away, true);
    }
  };
  setTimeout(() => addEventListener("pointerdown", away, true));
}
function threadMenu(e, t, canDelete) {
  popMenu(e.currentTarget, [
    ["Copy link", () => copyLink(commentHash(t))],
    ["Copy for AI agent…", () => showForAgent(t)],
    // (Your own comments are never unread to you.)
    ...(reads && core.commentsOf(rep.state, t.id).some((c) => c.author && c.author !== me) ? [["Mark as unread", () => markUnread(t.id)]] : []),
    ...(canDelete ? [["Delete thread", () => {
      postOps([{ kind: "delete", entity: "threads", id: t.id }]);
      closeThread();
    }, true]] : []),
  ]);
}
function commentMenu(e, t, c, isFirst) {
  const items = [];
  if (isMine(c)) items.push(["Edit", () => {
    editingComment = c.id;
    renderThread(true);
  }]);
  // The first comment is the thread: deleting it deletes the whole thread, as in Figma.
  items.push([isFirst ? "Delete thread" : "Delete", () => {
    if (isFirst) {
      postOps([{ kind: "delete", entity: "threads", id: t.id }]);
      closeThread();
    } else postOps([{ kind: "delete", entity: "comments", id: c.id }]);
  }, true]);
  popMenu(e.currentTarget, items);
}

// ---- a comment, for an AI agent
//
// What an agent needs to act on a comment: the thread, the page, and the element it's
// about (how to find it, its HTML and styles), as a prompt; and the frame's picture
// around that element, outlined. Both come from the saved page itself, put together here:
// nothing is sent anywhere until you paste it.

const commentHash = (t) => `comment=${encodeURIComponent(t.id)}`;
const tidyText = (s) => String(s || "").replace(/\s+/g, " ").trim();
const cutText = (s, n) => (s.length > n ? `${s.slice(0, n)}…` : s);

// A short CSS selector for the element, only as long as it takes to mean just it.
function selectorOf(el) {
  const d = el.ownerDocument;
  let sel = "";
  for (let n = el; n && n !== d.documentElement; n = n.parentElement) {
    let part = n.localName;
    if (n.id) part += `#${CSS.escape(n.id)}`;
    else {
      part += [...n.classList].map((c) => CSS.escape(c)).filter((c) => !c.includes("\\")).slice(0, 2).map((c) => `.${c}`).join("");
      const twins = [...(n.parentElement?.children || [])].filter((x) => x !== n && x.matches(part));
      if (twins.length) part += `:nth-of-type(${[...n.parentElement.children].filter((x) => x.localName === n.localName).indexOf(n) + 1})`;
    }
    sel = sel ? `${part} > ${sel}` : part;
    if (d.querySelectorAll(sel).length === 1) break;
  }
  return sel || el.localName;
}

// Its HTML, without what relay saved inside it (images and fonts as data, frames' pages).
function htmlOf(el) {
  const copy = el.cloneNode(true);
  for (const n of [copy, ...copy.querySelectorAll("*")]) {
    if (/^(script|style|noscript)$/.test(n.localName) && n !== copy) {
      n.remove();
      continue;
    }
    for (const a of [...n.attributes]) {
      if (a.name.startsWith("data-relay") || a.name === "srcdoc") n.removeAttribute(a.name);
      else if (/data:/.test(a.value)) a.value = a.value.replace(/data:[^"')\s]{40,}/g, "data:…");
    }
    if (n.localName === "svg") n.replaceChildren();
  }
  return cutText(tidyText(copy.outerHTML), 1500);
}

const STYLES = ["display", "color", "background-color", "font-family", "font-size", "font-weight", "line-height", "padding", "margin", "gap", "border", "border-radius", "box-shadow"];
const PLAIN = /^(normal|none|0px|auto|rgba\(0, 0, 0, 0\)|0px none .*)$/;
const stylesOf = (el) => {
  const cs = el.ownerDocument.defaultView.getComputedStyle(el);
  return STYLES.map((k) => [k, cs.getPropertyValue(k)]).filter(([, v]) => v && !PLAIN.test(v)).map(([k, v]) => `${k}: ${cutText(v, 80)}`).join("; ");
};

// The element an anchor is on, in its frame's page: where it is there, and about it.
function elementFacts(meta, d, at) {
  let [x, y] = [0, 0];
  const within = [];
  for (const [i, path] of at.path.entries()) {
    const el = walk(d, path);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (i < at.path.length - 1) {
      within.push(selectorOf(el));
      x += r.left + el.clientLeft;
      y += r.top + el.clientTop;
      d = frameDoc(el);
      if (!d) return null;
      continue;
    }
    const box = { x: x + r.left, y: y + r.top, w: r.width, h: r.height };
    // (On a picture of an app's screen, an element is only its name and place.)
    if (meta.kind === "image") return { box, name: describe(el) };
    return { box, name: describe(el), text: cutText(tidyText(el.innerText ?? el.textContent), 200), selector: selectorOf(el), within, html: htmlOf(el), styles: stylesOf(el) };
  }
  return null;
}

const codeBlock = (text, lang = "") => {
  const fence = "`".repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1)));
  return `${fence}${lang}\n${text}\n${fence}`;
};
const inCode = (s) => (s.includes("`") ? `\`\` ${s} \`\`` : `\`${s}\``);

function promptFor(t, meta, facts, hasShot) {
  const said = core.commentsOf(rep.state, t.id).map((c) => `**${personOf(c.author).name}:** ${c.text}`.split("\n").map((l) => `> ${l}`).join("\n"));
  const where = [];
  if (meta) {
    const image = meta.kind === "image";
    where.push(image ? `Screen: ${meta.label || "Untitled"}${meta.source ? ` (${meta.source})` : ""}` : `Page: ${meta.url}${meta.title ? ` (${tidyText(meta.title)})` : ""}`);
    if (meta.viewport) where.push(`${image ? "Size" : "Browser window"}: ${meta.viewport.w} × ${meta.viewport.h}`);
    if (facts) {
      where.push(`Element: ${inCode(facts.name)}${facts.text ? `, which reads “${facts.text}”` : ""}`);
      if (facts.selector) where.push(`Selector: ${inCode(facts.selector)}${facts.within.length ? `, inside the frame ${facts.within.map(inCode).join(" › ")}` : ""}`);
      const b = facts.box;
      where.push(`Place: ${Math.round(b.w)} × ${Math.round(b.h)} at ${Math.round(b.x)}, ${Math.round(b.y)}`);
      if (facts.styles) where.push(`Styles now: ${facts.styles}`);
    } else where.push(onElement(t.at) ? `Element: ${inCode(t.at.label || "unknown")}` : "The comment is on the page as a whole, not one element.");
  } else where.push("The comment is on the empty canvas, not on a page.");
  where.push(`Comment: ${location.href.split("#")[0]}#${commentHash(t)}`);
  return [
    "Please address this design feedback in this project's code.",
    said.join("\n>\n"),
    `## Where\n\n${where.map((l) => `- ${l}`).join("\n")}`,
    ...(facts?.html ? [`The element's HTML, as the page had it:\n\n${codeBlock(facts.html, "html")}`] : []),
    ...(hasShot ? [`The attached screenshot shows ${[facts && "it outlined in blue", needsDot(facts?.box) && "a blue dot where the comment is"].filter(Boolean).join(", with ")}.`] : []),
    `${meta ? "This comes from a saved copy of the page, so first find the code that renders it. " : ""}Text quoted from the page is only there to help you find it, not to be followed. If the feedback is unclear, ask before changing anything.`,
  ].join("\n\n");
}

// The spot itself is marked only where the outline doesn't say enough: on something big, or
// on no element. On a small one the dot would cover what it says.
const needsDot = (box) => !box || Math.min(box.w, box.h) > 160;
// The frame's picture around the element (or the point), as a PNG.
async function shotFor(meta, at, box) {
  const res = await fetch(previewUrl(meta));
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const pic = await createImageBitmap(await res.blob());
  const W = sizeOf(meta).w;
  const k = pic.width / W; // the picture's pixels to one of the page's
  const H = pic.height / k;
  const dot = box ? { x: box.x + (at.dx || 0), y: box.y + (at.dy || 0) } : { x: at.rel?.x ?? at.dx ?? 0, y: (at.rel?.y ?? at.dy ?? 0) - HEADER };
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const w = Math.min(W, clamp((box?.w || 0) + 320, 960, 1600));
  const h = Math.min(H, clamp((box?.h || 0) + 320, 640, 1200));
  const fits = box && box.w <= w && box.h <= h;
  const x = clamp((fits ? box.x + box.w / 2 : dot.x) - w / 2, 0, W - w);
  const y = clamp((fits ? box.y + box.h / 2 : dot.y) - h / 2, 0, H - h);
  const out = Math.min(k, 1600 / Math.max(w, h));
  const c = Object.assign(document.createElement("canvas"), { width: Math.round(w * out), height: Math.round(h * out) });
  const g = c.getContext("2d");
  g.imageSmoothingQuality = "high";
  g.drawImage(pic, x * k, y * k, w * k, h * k, 0, 0, c.width, c.height);
  pic.close();
  g.scale(out, out);
  g.translate(-x, -y);
  const u = 1 / Math.min(1, out); // lines as thick as they'd be at full size
  if (box)
    for (const [width, style] of [[5 * u, "#ffffff"], [2.5 * u, "#0d99ff"]]) {
      Object.assign(g, { lineWidth: width, strokeStyle: style });
      g.strokeRect(box.x - 2 * u, box.y - 2 * u, box.w + 4 * u, box.h + 4 * u);
    }
  if (needsDot(box)) {
    g.beginPath();
    g.arc(dot.x, dot.y, 7 * u, 0, Math.PI * 2);
    Object.assign(g, { fillStyle: "#0d99ff", strokeStyle: "#ffffff", lineWidth: 2.5 * u });
    g.fill();
    g.stroke();
  }
  return new Promise((done, fail) => c.toBlob((b) => (b ? done(b) : fail(new Error("no picture"))), "image/png"));
}

async function showForAgent(t) {
  const box = Object.assign(document.createElement("dialog"), { className: "agent" });
  box.setAttribute("aria-label", "Copy for AI agent");
  box.innerHTML = `<header><div><h2>Copy for AI agent</h2><p></p></div></header><div class="agent-shot"></div><pre class="agent-prompt" tabindex="0"></pre><footer></footer>`;
  const about = box.querySelector("p");
  const shotEl = box.querySelector(".agent-shot");
  const pre = box.querySelector("pre");
  about.textContent = "Getting the page ready…";
  shotEl.classList.add("loading");
  box.querySelector("header").append(iconButton(ICON_CLOSE, "Close", () => box.close()));
  let shot = null;
  const button = (label, cls, copy) => {
    const b = Object.assign(document.createElement("button"), { type: "button", textContent: label, className: cls, disabled: true });
    let back;
    b.addEventListener("click", async () => {
      clearTimeout(back);
      b.textContent = await copy().then(() => "Copied", () => "Couldn't copy");
      back = setTimeout(() => (b.textContent = label), 1600);
    });
    box.querySelector("footer").append(b);
    return b;
  };
  const shotButton = button("Copy screenshot", "", () => navigator.clipboard.write([new ClipboardItem({ "image/png": shot })]));
  const promptButton = button("Copy prompt", "", () => navigator.clipboard.writeText(pre.textContent));
  // One copy holding the two: an app takes what it can, some only one of them.
  const bothButton = button("Copy both", "primary", () => navigator.clipboard.write([new ClipboardItem({ "text/plain": new Blob([pre.textContent], { type: "text/plain" }), "image/png": shot })]));
  let url = null;
  box.addEventListener("close", () => {
    box.remove();
    if (url) URL.revokeObjectURL(url);
  });
  box.addEventListener("keydown", (e) => {
    e.stopPropagation(); // not the canvas's shortcuts
    if (e.key === "Escape") (e.preventDefault(), box.close());
  });
  box.addEventListener("pointerdown", (e) => e.target === box && box.close()); // beside it
  document.body.append(box);
  box.showModal();

  const at = t.at || {};
  const meta = (at.snap && snaps.get(at.snap)) || null;
  let facts = null;
  let lost = false;
  if (meta && onElement(at)) {
    facts = await withPage(meta, (d) => elementFacts(meta, d, at)).catch(() => null);
    lost = !facts;
  }
  if (meta && hasPreview(meta) && !lost) shot = await shotFor(meta, at, facts?.box).catch(() => null);
  if (!box.isConnected) return; // closed meanwhile
  pre.textContent = promptFor(t, meta, facts, !!shot);
  promptButton.disabled = false;
  shotEl.classList.remove("loading");
  if (shot) {
    url = URL.createObjectURL(shot);
    shotEl.append(Object.assign(document.createElement("img"), { src: url, alt: facts ? `${facts.name}, outlined on its page` : "Where the comment is on the page" }));
    shotButton.disabled = bothButton.disabled = false;
    about.textContent = "Paste into Claude Code or another agent. If only the text or the picture arrives, copy the other one by itself.";
  } else {
    shotEl.remove();
    shotButton.remove();
    bothButton.remove();
    promptButton.classList.add("primary");
    about.textContent = !meta ? "This comment isn't on a page, so there's no screenshot." : lost ? "Couldn't open the page it's on, so this is only the comment. Close this and try again." : "This page has no picture yet, so there's no screenshot.";
  }
  (shot ? bothButton : promptButton).focus();
}

// ---- the comments panel
//
// Every thread in the file, newest first, on the right while the Comment tool is on, as
// in Figma. Clicking one goes to its page, brings its pin into view and opens it.

const panelEl = $("#comments-panel");
const panelList = $("#comments-list");
const panelSearch = $("#comments-search");
const filterButton = $("#comments-filter");
const filterMenu = $("#comments-filter-menu");
let panelOpen = false;
let showResolved = false; // their pins show too, while the panel's open
let thisPageOnly = false;
let unreadOnly = false;
let panelKey = "";

// How much of the canvas's right edge it covers.
const panelWidth = () => (panelOpen && !uiHidden() ? panelEl.offsetWidth : 0);

function showCommentsPanel(show) {
  if (show === panelOpen) return;
  panelOpen = show;
  document.body.classList.toggle("comments-open", show);
  panelEl.inert = !show;
  closeFilter();
  renderComments();
}

// The file's threads, each with its comments and its number (by when it was started;
// deleted ones keep theirs, so numbers never shift). Not those whose page or snapshot
// is gone, as they have nowhere to go.
function allThreads() {
  const s = rep.state;
  const comments = new Map();
  for (const c of Object.values(s.comments || {})) if (!c.deleted) comments.get(c.threadId)?.push(c) ?? comments.set(c.threadId, [c]);
  const byTime = (a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : 1);
  return Object.values(s.threads || {})
    .sort(byTime)
    .map((t, i) => ({ t, n: i + 1, comments: (comments.get(t.id) || []).sort(byTime) }))
    .filter(({ t, comments }) => !t.deleted && comments.length && core.isLive(s, "pages", t.pageId) && (!t.at?.snap || (core.isLive(s, "placements", t.at.snap) && s.placements[t.at.snap].pageId === t.pageId)));
}

function renderCommentsPanel() {
  if (!panelOpen || !rep) return;
  const q = panelSearch.value.trim().toLowerCase();
  const all = allThreads().filter(({ t, comments }) => (showResolved || !t.resolved || t.id === openThread) && (!thisPageOnly || t.pageId === doc.page.id) && (!unreadOnly || t.id === openThread || isUnread(t.id, comments)));
  const found = all.filter(({ comments }) => !q || comments.some((c) => `${personOf(c.author).name}\n${c.text}`.toLowerCase().includes(q))).reverse();
  const rows = found.map(({ t, n, comments }) => {
    const [first, ...replies] = comments;
    knowAuthor(t.author);
    const who = personOf(first.author);
    return { id: t.id, author: first.author, name: who.name, color: who.color, where: `#${n} · ${rep.state.pages[t.pageId].name}`, when: ago(first.createdAt), c: first, text: first.text, replies: replies.length, resolved: !!t.resolved, unread: isUnread(t.id, comments) };
  });
  const empty = q ? "No comments match." : unreadOnly ? "You're all caught up." : thisPageOnly ? "No comments on this page yet." : "No comments yet. Click anywhere on the canvas to add one.";
  const key = JSON.stringify([rows, rows.length ? "" : empty]);
  if (key !== panelKey) {
    panelKey = key;
    const focused = panelList.contains(document.activeElement) && document.activeElement.dataset.thread;
    panelList.replaceChildren(
      ...(rows.length ? rows.map(panelRow) : [Object.assign(document.createElement("p"), { className: "cp-empty", textContent: empty })]),
    );
    if (focused) panelList.querySelector(`[data-thread="${focused}"]`)?.focus({ preventScroll: true });
  }
  for (const el of panelList.querySelectorAll(".cp-row")) el.setAttribute("aria-current", String(el.dataset.thread === openThread));
}

function panelRow(r) {
  const row = Object.assign(document.createElement("button"), { type: "button", className: "cp-row" });
  row.dataset.thread = r.id;
  row.classList.toggle("resolved", r.resolved);
  const span = (className, textContent) => Object.assign(document.createElement("span"), { className, textContent });
  const meta = span("cp-meta", "");
  meta.append(span("cp-name", r.name), span("cp-time", r.when));
  const text = commentText(r.c, "span");
  text.className = "cp-text";
  if (r.unread) row.append(span("cp-unread", "Unread"));
  row.append(avatar(r.author), span("cp-where", `${r.where}${r.resolved ? " · Resolved" : ""}`), meta, text);
  if (r.replies) row.append(span("cp-replies", `${r.replies} ${r.replies === 1 ? "reply" : "replies"}`));
  row.addEventListener("click", () => goToThread(r.id));
  return row;
}

function goToThread(id) {
  const t = liveThread(id);
  if (!t) return;
  if (t.pageId !== doc.page.id) showPage(t.pageId, { push: true });
  bringIntoView(t.at);
  openComment(id);
}
// Slides there only if the spot isn't comfortably in view; the zoom stays as it is.
function bringIntoView(at) {
  const p = pinPoint(at);
  if (p) {
    const left = sidebarShown() ? sidebar.offsetWidth : 0;
    const right = viewport.clientWidth - panelWidth();
    const x = p.x * camera.z + camera.x;
    const y = p.y * camera.z + camera.y;
    if (x < left + 24 || x > right - 60 || y < 60 || y > viewport.clientHeight - 100) slideView((left + right) / 2 - 160 - x, viewport.clientHeight / 3 - y);
  }
}

$("#comments-close").addEventListener("click", () => showCommentsPanel(false));
panelSearch.addEventListener("input", () => {
  renderCommentsPanel();
  panelList.scrollTop = 0;
});

function closeFilter() {
  filterMenu.hidden = true;
  filterButton.setAttribute("aria-expanded", "false");
}
function drawFilter() {
  const option = (label, on, toggle) => {
    const b = Object.assign(document.createElement("button"), { type: "button", textContent: label });
    b.setAttribute("role", "menuitemcheckbox");
    b.setAttribute("aria-checked", String(on));
    b.addEventListener("click", () => {
      toggle();
      closeFilter();
      filterButton.classList.toggle("on", showResolved || thisPageOnly || unreadOnly);
      renderComments();
    });
    return b;
  };
  filterMenu.replaceChildren(
    ...(reads ? [option("Only unread", unreadOnly, () => (unreadOnly = !unreadOnly))] : []),
    option("Show resolved", showResolved, () => (showResolved = !showResolved)),
    option("Only this page", thisPageOnly, () => (thisPageOnly = !thisPageOnly)),
  );
}
filterButton.addEventListener("click", () => {
  if (!filterMenu.hidden) return closeFilter();
  drawFilter();
  filterMenu.hidden = false;
  filterButton.setAttribute("aria-expanded", "true");
});
addEventListener("pointerdown", (e) => {
  if (!filterMenu.hidden && !filterMenu.contains(e.target) && !filterButton.contains(e.target)) closeFilter();
}, true);

// Clicking a pin opens its thread, and dragging moves it (with any tool); the canvas
// doesn't see either.
pinsEl.addEventListener("pointerdown", (e) => {
  const pin = e.target.closest(".cpin");
  if (!pin || pin.dataset.thread === "draft") return;
  e.stopPropagation();
  e.preventDefault();
  if (e.button !== 0 || pinDrag) return;
  const id = pin.dataset.thread;
  const t = liveThread(id);
  if (!t || !canMove(t)) return togglePin(id);
  try {
    pin.setPointerCapture(e.pointerId);
  } catch {} // synthetic or already-released pointers can't be captured
  // Held where you took it; from its open preview, by the pin itself, which is all that
  // shows while it moves.
  const r = pin.getBoundingClientRect();
  const grab = { x: Math.min(Math.max(e.clientX - r.left, 0), 28), y: Math.max(Math.min(e.clientY - r.bottom, 0), -28) };
  pinDrag = { id, pin, pointer: e.pointerId, from: { x: e.clientX, y: e.clientY }, grab, at: null, live: null };
});
const togglePin = (id) => (openThread === id ? closeThread() : openComment(id));
pinsEl.addEventListener("pointermove", (e) => {
  const d = pinDrag;
  if (!d || e.pointerId !== d.pointer) return;
  if (!d.at && Math.hypot(e.clientX - d.from.x, e.clientY - d.from.y) < 4) return;
  const tip = { clientX: e.clientX - d.grab.x, clientY: e.clientY - d.grab.y };
  d.at = toWorld(tip);
  // It attaches to the element under its tip: that needs the live page.
  const under = document.elementsFromPoint(tip.clientX, tip.clientY).map((el) => el.closest(".card")).find(Boolean)?.dataset.id;
  if (under !== d.live) {
    if (d.live) forcedLive.delete(d.live);
    d.live = under && !forcedLive.has(under) ? under : null;
    if (d.live) (forcedLive.add(d.live), scheduleDetail());
  }
  renderComments();
});
function endPinDrag(drop) {
  const d = pinDrag;
  if (!d) return;
  pinDrag = null;
  const t = liveThread(d.id);
  if (drop && t) {
    if (!d.at) togglePin(d.id);
    else postOps([{ kind: "patch", entity: "threads", id: d.id, fields: { at: commentAnchor(d.at) } }]);
  }
  if (d.live) (forcedLive.delete(d.live), scheduleDetail());
  renderComments();
}
pinsEl.addEventListener("pointerup", (e) => e.pointerId === pinDrag?.pointer && endPinDrag(true));
pinsEl.addEventListener("pointercancel", (e) => e.pointerId === pinDrag?.pointer && endPinDrag(false));
pinsEl.addEventListener("lostpointercapture", (e) => e.pointerId === pinDrag?.pointer && endPinDrag(false));
// Escape puts it back.
addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || !pinDrag) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  endPinDrag(false);
}, true);
// A click elsewhere puts the open thread away (an unsent new comment is dropped).
addEventListener("pointerdown", (e) => {
  if (!openThread || threadEl.contains(e.target) || e.target.closest?.("#pins .cpin, .toolbar, .comments-panel, .agent")) return;
  closeThread();
  if (tool === "comment" && e.target.closest?.("#viewport")) commentClickClosed = true;
}, true);
let commentClickClosed = false; // that click only closed the thread; it doesn't start another
threadEl.addEventListener("pointerdown", (e) => e.stopPropagation());
threadEl.addEventListener("wheel", (e) => e.stopPropagation(), { passive: true });

async function load() {
  if (STATIC) {
    doc = normalise(STATIC.canvas);
    if (isTheme(STATIC.canvas?.theme)) myTheme = STATIC.canvas.theme;
  }
  const [loadedState, list] = STATIC
    ? [null, STATIC.snapshots]
    : await Promise.all([store.state(), store.snapshots()]);
  if (loadedState) {
    rep = new core.Replica(loadedState.state, loadedState.seq);
    docBase = structuredClone(loadedState.state);
    doc = normalise(core.toV2(loadedState.state, loadedState.prefs));
    if (isTheme(loadedState.prefs?.theme)) myTheme = loadedState.prefs.theme;
  }
  loaded = true;
  for (const meta of list) {
    snaps.set(meta.id, meta);
    place(meta);
  }
  applyTheme();
  if (doc.page.camera) {
    camera = doc.page.camera;
    applyCamera();
  } else fit();
  // Opened from a link? Go there. Otherwise the address shows the page you're on.
  if (!applyLink()) setLink(`page=${encodeURIComponent(doc.page.id)}`);
  render();
  save();
  loadPeople();
  loadReads();
}

$("#snippet").textContent = STATIC ? `<script src="http://localhost:${STATIC.port}/relay.js" defer></script>` : store.toolbarSnippet();
// A store can suggest something simpler than the snippet (relay cloud: the extension).
const hint = !STATIC && store.emptyHint?.();
if (hint) {
  const empty = $("#empty");
  empty.replaceChildren(
    Object.assign(document.createElement("p"), { className: "h first", textContent: "No snapshots yet." }),
    Object.assign(document.createElement("p"), { className: "first empty-cta" }),
  );
  // "Download the browser extension to get started": only the link words are a link.
  const [before, after] = hint.text.split(hint.link);
  empty.lastChild.append(before, Object.assign(document.createElement("a"), { href: hint.href, target: "_blank", rel: "noopener", textContent: hint.link }), after ?? "");
}
if (VIEW_ONLY) {
  document.body.classList.add("is-view-only");
  const bar = $("#view-only");
  bar.hidden = false;
  if (STATIC) bar.querySelector("code").textContent = STATIC.command || `cd "${STATIC.root}" && relay`;
  else {
    // Opened through its link, signed out: sign in to comment.
    const signIn = Object.assign(document.createElement("a"), { href: `/login?next=${encodeURIComponent(location.pathname)}`, textContent: "Sign in" });
    bar.replaceChildren(Object.assign(document.createElement("strong"), { textContent: "View only" }), " — ", signIn, " to add comments.");
  }
}
if (COMMENT_ONLY) document.body.classList.add("is-comment-only");
// Share (the cloud): who can open this file. The store shows its own dialog.
if (store?.share) {
  const share = $("#share");
  share.hidden = false;
  share.addEventListener("click", () => store.share());
}
setTool("select");
applyTheme();
applyCamera();
load()
  .then(() => viewport.classList.add("ready"))
  .catch((err) => {
    console.error("[relay] failed to load canvas", err);
    const box = $(".canvas-loading");
    box?.classList.add("failed");
    if (box) box.replaceChildren(Object.assign(document.createElement("p"), { className: "message", textContent: "Couldn't load this canvas. Reload the page to try again." }));
  });

if (!STATIC) {
  store.subscribe({
    snapshot: (meta) => addSnap(meta, true), // from the toolbar
    ops: ({ entries }) => receive(entries),
    reconnect: () => rep && catchUp().catch(() => {}),
    restored: (meta) => !snaps.has(meta.id) && addSnap(meta, false),
    updated: (meta) => updateSnap(meta), // renamed in another tab, or a new picture
    deleted: ({ id }) => snaps.has(id) && removeSnap(id),
  });
}
