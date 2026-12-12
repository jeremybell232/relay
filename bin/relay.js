#!/usr/bin/env node
// relay — a tiny local server: serves the toolbar script, stores frozen page
// snapshots under ./<project>.relay, and hosts the canvas they get annotated on.

import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { execFile, execFileSync, spawn } from "node:child_process";
import { watchFile, rmSync, readdirSync } from "node:fs";
import os from "node:os";
import { LocalProject } from "../packages/server/src/local-project.js";
import { codeVersion, serverFiles } from "../packages/server/src/code-version.js";
import { PICTURE_VERSION, takePicture } from "../packages/server/src/picture.js";
import { addCloudPage, cloudPages, linkFor, Outbox, projectUrl } from "../packages/server/src/cloud-link.js";
import { imageSnapshot } from "../packages/core/src/image.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const args = process.argv.slice(2);

// Account commands (relay login, logout, whoami, projects) don't start a server.
if (["login", "logout", "whoami", "projects", "link", "unlink", "upload"].includes(args[0])) {
  const { runCloudCommand } = await import("./cloud.js");
  await runCloudCommand(args[0], args.slice(1));
  process.exit();
}
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
if (args.includes("--help") || args.includes("-h")) {
  console.log(`relay [--port 4400] [--dir .] [--open]

Saves to <dir>/<dir name>.relay/, e.g. checklists/checklists.relay/
--open opens the canvas in your browser (and just opens it if relay is already running).
The port defaults to the one in the project's toolbar snippet, else 4400.

Add to the page you're developing:
  <script src="http://localhost:4400/relay.js" defer></script>

Relay cloud:
  relay login      sign this computer in (opens your browser)
  relay logout     sign out
  relay whoami     who you're signed in as
  relay projects   your teams and their projects
  relay link       snap this folder into a cloud project (relay unlink to stop)
  relay upload     copy this folder's local snapshots, pages and notes to a cloud project`);
  process.exit(0);
}

// Which version of relay's code this server is running (the newest modification time
// of its files), so /relay:relay-on can spot a stale server and restart it.
const CODE_VERSION = codeVersion(path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."));

const ROOT_DIR = path.resolve(flag("dir", process.cwd()));
const OPEN = args.includes("--open");

// Relay belongs inside a project. Refuse folders where a canvas would just be clutter.
const HOME = os.homedir();
const NOT_PROJECTS = ["/", HOME, ...["Desktop", "Documents", "Downloads"].map((d) => path.join(HOME, d))];
if (NOT_PROJECTS.includes(ROOT_DIR) && !args.includes("--force")) {
  console.error(`relay: ${ROOT_DIR} isn't a project folder. Run relay from your project (or pass --dir <project>).`);
  process.exit(1);
}

// Use the port the project's toolbar snippet points at, so snapshots always reach this server.
async function snippetPort() {
  const files = ["index.html", "src/index.html", "public/index.html", "src/app.html", "src/layouts/Layout.astro"];
  for (const x of ["tsx", "jsx", "js", "ts"]) files.push(`app/root.${x}`);
  for (const d of ["app", "src/app"]) for (const x of ["tsx", "jsx", "js", "ts"]) files.push(`${d}/layout.${x}`);
  for (const d of ["pages", "src/pages"]) for (const x of ["tsx", "jsx", "js", "ts"]) files.push(`${d}/_document.${x}`);
  for (const f of files) {
    const src = await fs.readFile(path.join(ROOT_DIR, f), "utf8").catch(() => "");
    const m = src.match(/localhost:(\d{2,5})\/relay\.js/);
    if (m) return Number(m[1]);
  }
  return null;
}
const PORT = Number(flag("port", process.env.RELAY_PORT || (await snippetPort()) || 4400));
const URL_ = `http://localhost:${PORT}/`;

function openBrowser(url) {
  const [cmd, cmdArgs] =
    process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
  execFile(cmd, cmdArgs, () => {});
}
// Named after the project it belongs to, so it's obvious where it came from: checklists/checklists.relay/
const DIR = path.join(ROOT_DIR, `${path.basename(ROOT_DIR)}.relay`);
const SNAPS = path.join(DIR, "snaps");
const CANVAS = path.join(DIR, "canvas.json");
// Deleted snapshots wait here so the canvas can undo the delete; cleared after a week.
const TRASH = path.join(DIR, "trash");
const TRASH_DAYS = 7;

// `relay link`: this folder snaps into a relay cloud project instead (cloud-link.js).
// Looked up per request, so linking or unlinking takes effect without a restart.
const outbox = new Outbox(DIR, {
  render: (id, _file, meta) => oneAtATime(() => renderPicture(`/outbox/${id}.html`, meta)),
  log: (m) => console.log(m),
});
let pagesCache = { at: 0, value: null };
const MAX_BODY = 50 * 1024 * 1024;
const ID_RE = /^[a-z0-9-]+$/;

const STATIC = {
  "/relay.js": ["client/relay.js", "text/javascript"],
  "/": ["canvas/index.html", "text/html"],
  "/canvas.css": ["canvas/canvas.css", "text/css"],
  "/canvas.js": ["canvas/canvas.js", "text/javascript"],
  "/camera.js": ["canvas/camera.js", "text/javascript"],
  "/store-local.js": ["canvas/store-local.js", "text/javascript"],
};

const exists = (p) => fs.stat(p).then(() => true, () => false);

const isCanvas = async (dir) => (await exists(path.join(dir, "snaps"))) || (await exists(path.join(dir, "canvas.json")));

// Canvases used to live in .relay/ (and briefly relay/); move one over the first time.
for (const old of [".relay", "relay"]) {
  const from = path.join(ROOT_DIR, old);
  if (!(await exists(DIR)) && (await isCanvas(from))) {
    await fs.rename(from, DIR);
    console.log(`  moved ${old}/ → ${path.basename(DIR)}/`);
  }
}

// Never write into a "relay" folder that belongs to the project itself.
if (await exists(DIR)) {
  const ours = await isCanvas(DIR);
  const empty = (await fs.readdir(DIR)).length === 0;
  if (!ours && !empty) {
    console.error(`${DIR} already exists and isn't a relay canvas. Run relay from another folder or pass --dir.`);
    process.exit(1);
  }
}

await fs.mkdir(SNAPS, { recursive: true });
await fs.mkdir(TRASH, { recursive: true });
for (const f of await fs.readdir(TRASH).catch(() => [])) {
  const st = await fs.stat(path.join(TRASH, f)).catch(() => null);
  if (st && Date.now() - st.mtimeMs > TRASH_DAYS * 864e5) await fs.rm(path.join(TRASH, f), { force: true });
}
// Ignore the whole folder from inside itself, so no tracked file is touched.
await fs.writeFile(path.join(DIR, ".gitignore"), "*\n", { flag: "wx" }).catch(() => {});

// Pages, positions and annotations: kept in memory, changed by edit ops, written to
// canvas.json (see packages/server/src/local-project.js).
const project = await new LocalProject(CANVAS).load();

// The old macOS opener is replaced by canvas.html.
{
  const opener = path.join(DIR, "Open canvas.command");
  const text = await fs.readFile(opener, "utf8").catch(() => "");
  if (text.includes("Opens this project's relay canvas")) await fs.rm(opener, { force: true });
}

const clients = new Set();
const broadcast = (event, data) => {
  for (const res of clients) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
};

project.onOps((entries) => {
  broadcast("ops", { entries });
  // Canvas tabs still running older code reload the whole document on this.
  broadcast("canvas", { tab: entries.length && entries.every((e) => e.op.clientId === entries[0].op.clientId) ? entries[0].op.clientId : null });
  refreshStaticCanvas();
});

const send = (res, status, body, type = "application/json", headers = {}) => {
  res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store", ...headers });
  res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
};

const readBody = (req) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error("Snapshot too large"), { status: 413 }));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });

// Write to a temp file and rename, so a crash mid-write never leaves half a JSON file.
const writeAtomic = async (file, data) => {
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, data);
  await fs.rename(tmp, file);
};

const listSnapshots = async () => {
  const files = (await fs.readdir(SNAPS)).filter((f) => f.endsWith(".json"));
  const metas = await Promise.all(
    files.map((f) => fs.readFile(path.join(SNAPS, f), "utf8").then(JSON.parse).catch(() => null)),
  );
  return metas.filter(Boolean).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
};

// ---------------------------------------------------------------- canvas.html
//
// <project>.relay/canvas.html is what you open from the folder. With relay running
// it jumps to the live, editable canvas; without it, it shows everything view-only
// from data baked into the file. It's rewritten whenever the canvas changes.

const STATIC_FILE = path.join(DIR, "canvas.html");
const safeJson = (v) => JSON.stringify(v).replace(/</g, "\\u003c");

async function writeStaticCanvas() {
  const [indexHtml, css, camera, app] = await Promise.all(
    ["canvas/index.html", "canvas/canvas.css", "canvas/camera.js", "canvas/canvas.js"].map((f) => fs.readFile(path.join(ROOT, f), "utf8")),
  );
  const snapshots = await listSnapshots();
  const pages = {};
  for (const m of snapshots) pages[m.id] = await fs.readFile(path.join(SNAPS, `${m.id}.html`), "utf8").catch(() => "");
  const canvas = JSON.parse((await fs.readFile(CANVAS, "utf8").catch(() => null)) || '{"version":1,"layout":{},"annotations":[]}');

  // One self-contained module: camera helpers inlined, the import dropped.
  const script = (camera.replace(/^export /gm, "") + "\n" + app.replace(/^import .*from "\/camera\.js";\n/m, ""))
    // A literal "</script" inside the code would end the inline <script> early.
    .replace(/<\/script/gi, "<\\/script");
  // The exact command to run, so it works without `npm link`.
  const command = `cd ${JSON.stringify(ROOT_DIR)} && node ${JSON.stringify(path.join(ROOT, "bin", "relay.js"))} --port ${PORT} --open`;
  const data = { root: ROOT_DIR, dir: DIR, port: PORT, command, canvas, snapshots, pages };

  const redirect = `
    // Relay running for this project? Then open the live, editable canvas instead.
    (async () => {
      const ports = [${PORT}, ...Array.from({ length: 12 }, (_, i) => 4400 + i)];
      for (const port of new Set(ports)) {
        try {
          const info = await fetch("http://localhost:" + port + "/api/info", { signal: AbortSignal.timeout(300) }).then((r) => r.json());
          if (info.dir === ${safeJson(DIR)}) return location.replace("http://localhost:" + port + "/" + location.hash); // keep a #page= / #snap= link
        } catch {}
      }
    })();`;

  // Function replacers, so "$&"-style sequences in the inlined code stay literal.
  const html = indexHtml
    .replace("<title>relay</title>", () => `<title>${path.basename(ROOT_DIR)} · relay canvas</title>`)
    .replace('<link rel="stylesheet" href="/canvas.css" />', () => `<style>\n${css}\n</style>`)
    .replace(
      '<script type="module" src="/canvas.js"></script>',
      () => `<script>${redirect}\nwindow.RELAY_STATIC = ${safeJson(data)};</script>\n<script type="module">\n${script}\n</script>`,
    );
  await fs.writeFile(STATIC_FILE + ".tmp", html);
  await fs.rename(STATIC_FILE + ".tmp", STATIC_FILE);
}

let staticTimer;
const refreshStaticCanvas = () => {
  clearTimeout(staticTimer);
  staticTimer = setTimeout(() => writeStaticCanvas().catch((e) => console.error("relay: couldn't write canvas.html:", e.message)), 400);
};

const newId = () => `${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;

// ---------------------------------------------------------------- previews
//
// The canvas shows a picture of each snapshot when zoomed out and only keeps the few
// you're looking at closely as live pages; dozens of live pages are what made big
// canvases lag. Pictures are taken with the Chrome already installed on this machine,
// headless, through its DevTools protocol (Node's built-in WebSocket), in a throwaway
// profile. No Chrome (or an old Node) just means no pictures: everything stays live.

const PREVIEW_VERSION = PICTURE_VERSION;
const CHROME_PATHS = {
  darwin: [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
  ],
  linux: ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/microsoft-edge"],
  win32: [
    `${process.env["PROGRAMFILES"]}\\Google\\Chrome\\Application\\chrome.exe`,
    `${process.env["PROGRAMFILES(X86)"]}\\Google\\Chrome\\Application\\chrome.exe`,
    `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`,
    `${process.env["PROGRAMFILES(X86)"]}\\Microsoft\\Edge\\Application\\msedge.exe`,
  ],
};
let chromePath;
async function findChrome() {
  if (chromePath !== undefined) return chromePath;
  chromePath = null;
  if (typeof WebSocket !== "function") return null; // Node 22+
  if (process.env.RELAY_CHROME === "none") return null; // pictures off (tests)
  for (const p of [process.env.RELAY_CHROME, ...(CHROME_PATHS[process.platform] || [])].filter(Boolean)) {
    if (await exists(p)) return (chromePath = p);
  }
  return null;
}

// One headless Chrome, started on demand and closed when idle.
let browser = null; // { proc, ws, send, on, session }
let browserIdle;
async function getBrowser() {
  clearTimeout(browserIdle);
  if (browser) return browser;
  const exe = await findChrome();
  if (!exe) return null;
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), `relay-chrome-${process.pid}-`));
  const proc = spawn(exe, [
    "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run",
    "--no-default-browser-check", "--disable-extensions", "--hide-scrollbars", "--mute-audio",
    "--disable-background-networking", "--disable-sync", "--force-color-profile=srgb", "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] });
  const wsUrl = await new Promise((resolve, reject) => {
    let err = "";
    const t = setTimeout(() => reject(new Error("Chrome didn't start")), 15000);
    proc.stderr.on("data", (d) => {
      err += d;
      const m = err.match(/DevTools listening on (ws:\/\/\S+)/);
      if (m) clearTimeout(t), resolve(m[1]);
    });
    proc.on("exit", () => reject(new Error("Chrome exited")));
  });
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => ((ws.onopen = resolve), (ws.onerror = reject)));
  let seq = 0;
  const pending = new Map();
  const listeners = new Set();
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
    } else for (const l of listeners) l(msg);
  };
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  const close = () => {
    try { ws.close(); } catch {}
    proc.kill();
    try {
      rmSync(profile, { recursive: true, force: true }); // synchronous: this can run as relay exits
    } catch {}
    browser = null;
  };
  proc.on("exit", () => (browser = null));
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  await send("Page.enable", {}, sessionId);
  browser = { send: (m, p) => send(m, p, sessionId), on: (f) => listeners.add(f), off: (f) => listeners.delete(f), session: sessionId, close };
  return browser;
}
process.on("exit", () => browser?.close());
// Stopped by a signal (a restart, a test, Ctrl-C), Node exits without "exit" handlers
// unless it handles the signal: close Chrome first, or it runs on with nobody to close it.
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) {
  process.once(signal, () => {
    browser?.close();
    process.exit(signal === "SIGINT" ? 130 : 143);
  });
}
// Chromes and profiles left by a relay that didn't get to clean up (killed, crashed).
try {
  for (const name of readdirSync(os.tmpdir())) {
    const m = name.match(/^relay-chrome-(\d+)-/);
    if (!m) continue;
    let alive = false;
    try {
      process.kill(Number(m[1]), 0);
      alive = true;
    } catch {}
    if (alive) continue;
    if (process.platform !== "win32") {
      try {
        execFileSync("pkill", ["-f", `user-data-dir=${path.join(os.tmpdir(), name)}`], { stdio: "ignore" });
      } catch {} // none running
    }
    rmSync(path.join(os.tmpdir(), name), { recursive: true, force: true });
  }
} catch {}

// Restores the scroll positions the capture recorded (as the canvas does), then waits
// for fonts and images, then reports the page's real height.


// A picture of a snapshot page served by this server at `pagePath`: { data (webp), w, h }, or null without Chrome.
async function renderPicture(pagePath, meta) {
  const b = await getBrowser();
  if (!b) return null;
  const cdp = {
    send: (method, params) => b.send(method, params),
    on(event, fn) {
      const h = (msg) => msg.method === event && msg.sessionId === b.session && fn(msg.params);
      b.on(h);
      return () => b.off(h);
    },
  };
  return takePicture(cdp, { url: `http://127.0.0.1:${PORT}${pagePath}`, meta });
}

// Pictures are taken one at a time (one Chrome tab); this keeps cloud uploads in that line too.
let pictureLine = Promise.resolve();
const oneAtATime = (fn) => {
  const run = pictureLine.then(fn, fn);
  pictureLine = run.catch(() => {});
  return run;
};

async function renderPreview(id) {
  const file = path.join(SNAPS, `${id}.json`);
  const meta = JSON.parse(await fs.readFile(file, "utf8"));
  const pic = await oneAtATime(() => renderPicture(`/snaps/${id}.html`, meta));
  if (!pic) return false;
  const { w, h } = pic;
  await fs.writeFile(path.join(SNAPS, `${id}.webp`), pic.data);
  // The page's real height becomes the card's height, so picture and live page match.
  const latest = JSON.parse(await fs.readFile(file, "utf8").catch(() => "null"));
  if (!latest) return false; // deleted meanwhile
  latest.pageHeight = h;
  latest.preview = { w, h, v: Date.now(), r: PREVIEW_VERSION };
  await fs.writeFile(file, JSON.stringify(latest, null, 2));
  broadcast("updated", latest);
  return true;
}

// Pictures are taken one at a time, newest first; Chrome closes after a quiet spell.
const previewQueue = [];
let previewing = false;
function queuePreview(id, front = false) {
  if (previewQueue.includes(id)) return;
  front ? previewQueue.unshift(id) : previewQueue.push(id);
  pumpPreviews();
}
async function pumpPreviews() {
  if (previewing) return;
  previewing = true;
  while (previewQueue.length) {
    const id = previewQueue.shift();
    if (!(await exists(path.join(SNAPS, `${id}.html`)))) continue;
    try {
      if (!(await renderPreview(id))) break; // no Chrome: stop trying
    } catch (e) {
      console.error(`relay: couldn't take a preview of ${id}: ${e.message}`);
      browser?.close(); // start fresh for the next one
    }
  }
  previewing = false;
  clearTimeout(browserIdle);
  browserIdle = setTimeout(() => browser?.close(), 20000);
}
// Snapshots taken before previews existed (or with an older renderer) get one now.
async function backfillPreviews() {
  if (!(await findChrome())) return;
  const metas = (await listSnapshots()).reverse();
  for (const m of metas) if (!m.preview || m.preview.r !== PREVIEW_VERSION) queuePreview(m.id);
}

async function handle(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const p = url.pathname;

  // The toolbar posts from whatever localhost port the dev server is on.
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Relay-Why, X-Relay-Tab");
  if (req.method === "OPTIONS") return send(res, 204, "");

  const link = await linkFor(ROOT_DIR);
  if (link) {
    // The canvas lives in the cloud now.
    if (req.method === "GET" && (p === "/" || p === "/index.html")) {
      res.writeHead(302, { Location: projectUrl(link) });
      return res.end();
    }
    // The toolbar's page picker shows the cloud project's pages.
    if (p === "/api/canvas" && req.method === "GET") {
      if (Date.now() - pagesCache.at > 3000) pagesCache = { at: Date.now(), value: await cloudPages(link) };
      return send(res, 200, pagesCache.value);
    }
    if (p === "/api/pages" && req.method === "POST") {
      const { name } = JSON.parse((await readBody(req)) || "{}");
      pagesCache.at = 0;
      return send(res, 201, await addCloudPage(link, name, `p${randomBytes(4).toString("hex")}`));
    }
    const out = p.match(/^\/outbox\/([^/]+)\.html$/);
    if (out && req.method === "GET" && ID_RE.test(out[1])) {
      const html = await fs.readFile(path.join(DIR, "outbox", `${out[1]}.html`)).catch(() => null);
      if (!html) return send(res, 404, "Not found", "text/plain");
      return send(res, 200, html, "text/html; charset=utf-8", { "Content-Security-Policy": "script-src 'none'; object-src 'none'" });
    }
  }

  if (req.method === "GET" && STATIC[p]) {
    const [file, type] = STATIC[p];
    let body = await fs.readFile(path.join(ROOT, file), "utf8");
    // The canvas page starts in the canvas's theme, before anything is drawn.
    const theme = project.prefs?.theme;
    if (p === "/" && (theme === "dark" || theme === "light")) body = body.replace("<html lang=\"en\">", () => `<html lang="en" data-theme="${theme}" data-relay-theme="${theme}">`);
    return send(res, 200, body, `${type}; charset=utf-8`);
  }

  // The shared data model, loaded by the canvas as ES modules.
  const core = p.match(/^\/core\/([a-z-]+\.js)$/);
  if (core && req.method === "GET") {
    const src = await fs.readFile(path.join(ROOT, "packages/core/src", core[1])).catch(() => null);
    return src ? send(res, 200, src, "text/javascript; charset=utf-8") : send(res, 404, "Not found", "text/plain");
  }

  if (p === "/api/events") {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
    res.write(": connected\n\n");
    clients.add(res);
    req.on("close", () => clients.delete(res));
    return;
  }

  // Lets `relay.mjs off` find which project this server belongs to.
  if (p === "/api/info") return send(res, 200, { root: ROOT_DIR, dir: DIR, port: PORT, code: CODE_VERSION });

  // Tells every open page to take its toolbar down right away.
  if (p === "/api/off" && req.method === "POST") {
    broadcast("off", {});
    return send(res, 200, { ok: true, pages: clients.size });
  }

  // `/relay-off` stops a relay that `/relay` started in the background.
  if (p === "/api/shutdown" && req.method === "POST") {
    send(res, 200, { ok: true });
    setTimeout(() => process.exit(0), 50);
    return;
  }

  if (p === "/api/snapshots" && req.method === "GET") return send(res, 200, await listSnapshots());

  if (p === "/api/snapshots" && req.method === "POST") {
    const body = JSON.parse(await readBody(req));
    let { html, meta } = body;
    // An image (a simulator screenshot, a Flutter app, a design export), as base64:
    // kept as a tiny page showing it at its on-screen size.
    if (typeof body.image === "string") {
      try {
        const made = imageSnapshot({ bytes: Buffer.from(body.image, "base64"), scale: body.scale, title: meta?.title, source: meta?.source, elements: body.elements });
        html = made.html;
        meta = { ...made.meta, label: meta?.label, page: meta?.page };
      } catch (e) {
        return send(res, 400, { error: e.message });
      }
    }
    if (typeof html !== "string" || !meta) return send(res, 400, { error: "Expected { html, meta } or { image, meta }" });
    // An image dropped on the canvas comes with its id: the canvas has its place ready.
    const given = typeof body.id === "string" && body.id.length <= 64 && ID_RE.test(body.id) && !(await fs.stat(path.join(SNAPS, `${body.id}.json`)).catch(() => null));
    const id = given ? body.id : newId();
    const record = {
      id,
      url: String(meta.url || ""),
      title: String(meta.title || ""),
      label: String(meta.label || ""),
      viewport: meta.viewport,
      scroll: meta.scroll,
      docHeight: meta.docHeight,
      ...(meta.kind === "image" ? { kind: "image", source: String(meta.source || "").slice(0, 200), image: meta.image } : {}),
      // The canvas page the toolbar sent it to; the canvas places it there.
      ...(typeof meta.page === "string" && /^[\w-]{1,40}$/.test(meta.page) ? { page: meta.page } : {}),
      createdAt: new Date().toISOString(),
    };
    if (link) {
      // Kept in the outbox until it's uploaded; offline or signed out, it waits there.
      await outbox.add(record, html);
      console.log(`  ◉ ${id}  ${record.label || record.title || record.url}  → ${link.name}`);
      try {
        await outbox.flush(link);
        return send(res, 201, { ...record, cloud: projectUrl(link) });
      } catch (e) {
        console.error(`relay: couldn't upload yet (${e.message}); will retry`);
        return send(res, 202, { ...record, queued: true, error: e.message });
      }
    }
    await fs.writeFile(path.join(SNAPS, `${id}.html`), html);
    await fs.writeFile(path.join(SNAPS, `${id}.json`), JSON.stringify(record, null, 2));
    broadcast(body.quiet ? "restored" : "snapshot", record); // quiet: no jumping to it
    queuePreview(id, true);
    refreshStaticCanvas();
    console.log(`  ◉ ${id}  ${record.label || record.title || record.url}`);
    return send(res, 201, record);
  }

  // Rename a snapshot (its label), from the canvas sidebar.
  const patch = p.match(/^\/api\/snapshots\/([^/]+)$/);
  if (patch && req.method === "PATCH") {
    const id = patch[1];
    if (!ID_RE.test(id)) return send(res, 400, { error: "Bad id" });
    const file = path.join(SNAPS, `${id}.json`);
    const record = JSON.parse((await fs.readFile(file, "utf8").catch(() => "null")) || "null");
    if (!record) return send(res, 404, { error: "Not found" });
    const { label } = JSON.parse((await readBody(req)) || "{}");
    record.label = String(label ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
    await fs.writeFile(file, JSON.stringify(record, null, 2));
    broadcast("updated", record);
    refreshStaticCanvas();
    return send(res, 200, record);
  }

  const del = p.match(/^\/api\/snapshots\/([^/]+)$/);
  if (del && req.method === "DELETE") {
    const id = del[1];
    if (!ID_RE.test(id)) return send(res, 400, { error: "Bad id" });
    // Into the trash rather than gone, so it can be restored (undo).
    const now = new Date();
    for (const ext of ["html", "json", "webp"]) {
      const from = path.join(SNAPS, `${id}.${ext}`);
      await fs.rename(from, path.join(TRASH, `${id}.${ext}`)).catch(() => {});
      await fs.utimes(path.join(TRASH, `${id}.${ext}`), now, now).catch(() => {}); // the week starts now
    }
    // A record of why each snapshot went to the trash (undo, delete, cut, page deleted),
    // so a snapshot that seems to vanish can be traced. Kept short.
    const why = String(req.headers["x-relay-why"] || "unknown").slice(0, 40);
    const line = `${new Date().toISOString()}  trashed ${id}  (${why})\n`;
    const logFile = path.join(DIR, "relay.log");
    fs.appendFile(logFile, line)
      .then(() => fs.stat(logFile))
      .then((st) => st.size > 200000 && fs.readFile(logFile, "utf8").then((t) => fs.writeFile(logFile, t.slice(-100000))))
      .catch(() => {});
    broadcast("deleted", { id });
    refreshStaticCanvas();
    return send(res, 200, { ok: true });
  }

  // Copy a snapshot (canvas copy/paste): its page, picture and record, under a new id.
  // Works from the trash too, for pasting a snapshot whose original was cut.
  const dup = p.match(/^\/api\/snapshots\/([^/]+)\/duplicate$/);
  if (dup && req.method === "POST") {
    const id = dup[1];
    if (!ID_RE.test(id)) return send(res, 400, { error: "Bad id" });
    let from = SNAPS;
    if (!(await exists(path.join(SNAPS, `${id}.json`)))) from = TRASH;
    const record = JSON.parse((await fs.readFile(path.join(from, `${id}.json`), "utf8").catch(() => "null")) || "null");
    const html = await fs.readFile(path.join(from, `${id}.html`)).catch(() => null);
    if (!record || !html) return send(res, 404, { error: "Not found" });
    const copy = { ...record, id: newId() };
    delete copy.page; // it goes wherever it's pasted
    await fs.writeFile(path.join(SNAPS, `${copy.id}.html`), html);
    const pic = await fs.readFile(path.join(from, `${id}.webp`)).catch(() => null);
    if (pic) await fs.writeFile(path.join(SNAPS, `${copy.id}.webp`), pic);
    else delete copy.preview;
    await fs.writeFile(path.join(SNAPS, `${copy.id}.json`), JSON.stringify(copy, null, 2));
    broadcast("restored", copy); // other canvas tabs learn about it
    refreshStaticCanvas();
    return send(res, 201, copy);
  }

  const restore = p.match(/^\/api\/snapshots\/([^/]+)\/restore$/);
  if (restore && req.method === "POST") {
    const id = restore[1];
    if (!ID_RE.test(id)) return send(res, 400, { error: "Bad id" });
    for (const ext of ["html", "json", "webp"]) await fs.rename(path.join(TRASH, `${id}.${ext}`), path.join(SNAPS, `${id}.${ext}`)).catch(() => {});
    const meta = await fs.readFile(path.join(SNAPS, `${id}.json`), "utf8").then(JSON.parse).catch(() => null);
    if (!meta) return send(res, 404, { error: "Not in the trash any more" });
    broadcast("restored", meta);
    refreshStaticCanvas();
    return send(res, 200, meta);
  }

  // A snapshot's picture. Its URL carries a version, so it can be cached for good.
  const pic = p.match(/^\/snaps\/([^/]+)\.webp$/);
  if (pic && req.method === "GET") {
    if (!ID_RE.test(pic[1])) return send(res, 400, "Bad id", "text/plain");
    const img = await fs.readFile(path.join(SNAPS, `${pic[1]}.webp`)).catch(() => null);
    if (!img) return send(res, 404, "Not found", "text/plain");
    return send(res, 200, img, "image/webp", { "Cache-Control": "public, max-age=31536000, immutable" });
  }

  const snap = p.match(/^\/snaps\/([^/]+)\.html$/);
  if (snap && req.method === "GET") {
    if (!ID_RE.test(snap[1])) return send(res, 400, "Bad id", "text/plain");
    const html = await fs.readFile(path.join(SNAPS, `${snap[1]}.html`)).catch(() => null);
    if (!html) return send(res, 404, "Not found", "text/plain");
    // Belt and braces: the capture strips scripts, and this makes sure nothing runs anyway.
    return send(res, 200, html, "text/html; charset=utf-8", {
      "Content-Security-Policy": "script-src 'none'; object-src 'none'",
    });
  }

  // The whole project state and where the log is up to; a canvas loads this, then
  // follows the "ops" events.
  if (p === "/api/state" && req.method === "GET") return send(res, 200, { state: project.state, prefs: project.prefs, seq: project.seq });

  // Ops since a sequence number (catching up after a dropped connection). 410: too far
  // back, load /api/state again.
  if (p === "/api/ops" && req.method === "GET") {
    const entries = project.since(Number(url.searchParams.get("since") || 0));
    return entries ? send(res, 200, { entries, seq: project.seq }) : send(res, 410, { error: "Reload the state" });
  }

  if (p === "/api/ops" && req.method === "POST") {
    const { clientId, ops } = JSON.parse((await readBody(req)) || "{}");
    const result = await project.submit(String(clientId || "").slice(0, 64), ops);
    return send(res, result.rejected.length && !result.accepted.length ? 400 : 200, result);
  }

  // This person's current page and cameras.
  if (p === "/api/prefs" && req.method === "PUT") {
    await project.setPrefs(JSON.parse((await readBody(req)) || "{}"));
    refreshStaticCanvas();
    return send(res, 200, { ok: true });
  }

  // The page-shaped document (canvas.json's format), for tools and older canvas tabs.
  if (p === "/api/canvas" && req.method === "GET") return send(res, 200, project.document());

  // Older canvas tabs save the whole document; it becomes ops (so a stale copy can't
  // undo other changes, or bring back a deleted page).
  if (p === "/api/canvas" && req.method === "PUT") {
    const incoming = JSON.parse(await readBody(req)); // refuse anything that isn't JSON
    await project.putDocument(incoming, String(req.headers["x-relay-tab"] || "legacy").slice(0, 64));
    refreshStaticCanvas();
    return send(res, 200, { ok: true });
  }

  // Add a page (from the toolbar's page picker). Open canvases pick it up.
  if (p === "/api/pages" && req.method === "POST") {
    const { name } = JSON.parse((await readBody(req)) || "{}");
    const page = await project.addPage(name, `p${randomBytes(4).toString("hex")}`);
    return send(res, 201, page);
  }

  send(res, 404, { error: "Not found" });
}

const server = http.createServer((req, res) =>
  handle(req, res).catch((err) => {
    console.error(err);
    if (!res.headersSent) send(res, err.status || 500, { error: err.message });
    else res.end();
  }),
);

server.on("error", async (err) => {
  if (err.code !== "EADDRINUSE") {
    console.error(err);
    process.exit(1);
  }
  // Already running for this project? Then just open it.
  const info = await fetch(`${URL_}api/info`, { signal: AbortSignal.timeout(800) }).then((r) => r.json()).catch(() => null);
  if (info?.root === ROOT_DIR) {
    console.log(`relay is already running for this project → ${URL_}`);
    await writeStaticCanvas().catch(() => {});
    if (OPEN) openBrowser(URL_);
    process.exit(0);
  }
  console.error(
    info?.root
      ? `Port ${PORT} is used by relay for ${info.root}. Stop that one, or run: relay --port ${PORT + 1}`
      : `Port ${PORT} is in use. Try: relay --port ${PORT + 1}`,
  );
  process.exit(1);
});

server.listen(PORT, "127.0.0.1", async () => {
  const link = await linkFor(ROOT_DIR);
  if (link) {
    console.log(`relay: this folder snaps into "${link.name}" on relay cloud (relay unlink to stop)`);
    outbox.flush(link).then((n) => n && console.log(`  uploaded ${n} waiting snapshot${n === 1 ? "" : "s"}`)).catch((e) => console.error(`relay: snapshots waiting to upload: ${e.message}`));
  }
  backfillPreviews().catch(() => {});
  if (OPEN) openBrowser(URL_);
  refreshStaticCanvas(); // bring canvas.html up to date with whatever is on disk
  console.log(`relay → http://localhost:${PORT}
  ${link ? `snapshots go to ${projectUrl(link)}` : `saving to ${path.relative(process.cwd(), DIR) || "."}/`}
  add to your page: <script src="http://localhost:${PORT}/relay.js" defer></script>`);
});

// Updating relay (a plugin update, a git pull) changes this file. A relay left running
// would keep serving the old server code next to the new page and canvas code, so it
// restarts itself: stop listening, then start a fresh copy with the same arguments.
let restarting = false;
const onCodeChange = (now, before) => {
  if (restarting || now.mtimeMs === before.mtimeMs || !now.mtimeMs) return;
  restarting = true;
  console.log("relay: code updated, restarting…");
  server.close(() => {
    // The new copy can only take the port once this one has let it go.
    spawn(process.execPath, [fileURLToPath(import.meta.url), ...args.filter((a) => a !== "--open")], {
      cwd: process.cwd(),
      detached: true,
      stdio: "ignore",
    }).unref();
    process.exit(0);
  });
  server.closeAllConnections(); // open canvases and toolbars hold event streams; they reconnect
};
for (const file of serverFiles(ROOT)) watchFile(file, { interval: 2000 }, onCodeChange);
