#!/usr/bin/env node
// Fast path for the /relay skill: does every deterministic step in one run so
// Claude only has to start the servers.
//
//   node ~/.claude/skills/relay/relay.mjs add   [--dir .]   insert toolbar + launch configs
//                                                           (shared layout, or every page of a plain site)
//   node ~/.claude/skills/relay/relay.mjs off   [--dir .]   remove them again
//
// Prints one JSON object describing what it did. Node resolves this file through
// the skill symlink, so ../../bin/relay.js is the real relay checkout.
//
// The relay launch config goes in the *session's* .claude/launch.json (the folder
// Claude was opened in), with --dir pointing at the project, so it also works when
// a session is opened somewhere other than the project itself.

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import net from "node:net";
import os from "node:os";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";

const run_ = promisify(execFile);

const RELAY_BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../bin/relay.js");
const args = process.argv.slice(2);
const cmd = args[0] || "add";
const dirFlag = args.indexOf("--dir");
const ROOT = path.resolve(dirFlag >= 0 ? args[dirFlag + 1] : process.cwd());
const SESSION = process.cwd();
const LAUNCH = path.join(SESSION, ".claude", "launch.json");
const START = "relay:start";

const read = (p) => fs.readFile(p, "utf8").catch(() => null);
const exists = async (p) => (await read(p)) != null;
const rel = (root, f) => path.relative(root, f) || f;

// Folders that are never projects; never scan or edit inside them as a whole.
const HOME = os.homedir();
const NOT_PROJECTS = new Set(["/", HOME, ...["Desktop", "Documents", "Downloads"].map((d) => path.join(HOME, d))]);

// ---------------------------------------------------------------- finding files

// Never look inside these: dependencies, build output, caches, relay's own folders.
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", "out", ".next", ".nuxt", ".output", ".svelte-kit", ".astro", ".vercel", ".netlify", ".cache", ".turbo", "coverage", "vendor", "bower_components", "tmp", "temp"]);
const skipDir = (name) => SKIP_DIRS.has(name) || name.startsWith(".") || name.endsWith(".relay");

// Project files with one of `exts`, honouring .gitignore when the project is a git repo.
async function projectFiles(root, exts) {
  const want = (f) => exts.some((x) => f.toLowerCase().endsWith(x)) && !f.split(/[\\/]/).slice(0, -1).some(skipDir);
  try {
    const { stdout } = await run_("git", ["-C", root, "ls-files", "--cached", "--others", "--exclude-standard"]);
    const files = stdout.split("\n").filter(Boolean);
    if (files.length) return files.filter(want).map((f) => path.join(root, f));
  } catch {} // not a git repo
  const found = [];
  async function walk(dir, depth) {
    if (depth > 8 || found.length > 5000) return;
    for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!skipDir(e.name)) await walk(p, depth + 1);
      } else if (want(e.name)) found.push(p);
    }
  }
  await walk(root, 0);
  return found;
}

const hasBody = (src) => /<\/body>/i.test(src);

// ---------------------------------------------------------------- what to edit
//
// Wherever a framework has one layout shared by every route, edit only that. Plain
// sites (and single-page apps, which have one page) get every real HTML page.

async function detect(root) {
  const pkg = JSON.parse((await read(path.join(root, "package.json"))) || "null");
  const deps = { ...pkg?.dependencies, ...pkg?.devDependencies };
  const first = async (files) => {
    for (const f of files) if (await exists(path.join(root, f))) return path.join(root, f);
    return null;
  };
  const exts = ["tsx", "jsx", "js", "ts"];

  if (deps.next) {
    const appLayout = await first(["app", "src/app"].flatMap((d) => exts.map((x) => `${d}/layout.${x}`)));
    if (appLayout) return { framework: "Next.js (app router)", targets: [{ file: appLayout, kind: "next-app" }] };
    const doc = await first(["pages", "src/pages"].flatMap((d) => exts.map((x) => `${d}/_document.${x}`)));
    if (doc) return { framework: "Next.js (pages router)", targets: [{ file: doc, kind: "jsx" }] };
    return { framework: "Next.js (pages router)", targets: [], note: "No pages/_document file; create one (Next's default) and run /relay again." };
  }
  if (deps.astro) {
    // Every layout or page that renders the document shell.
    const files = (await projectFiles(root, [".astro"])).filter((f) => f.includes(`${path.sep}src${path.sep}`));
    const shells = [];
    for (const f of files) if (hasBody((await read(f)) || "")) shells.push({ file: f, kind: "astro" });
    return { framework: "Astro", targets: shells };
  }
  if (deps["@sveltejs/kit"]) {
    const app = await first(["src/app.html"]);
    return { framework: "SvelteKit", targets: app ? [{ file: app, kind: "html" }] : [] };
  }
  if (Object.keys(deps).some((d) => d.startsWith("@remix-run/") || d === "@react-router/dev")) {
    const rootFile = await first(exts.map((x) => `app/root.${x}`));
    return { framework: deps["@react-router/dev"] ? "React Router" : "Remix", targets: rootFile ? [{ file: rootFile, kind: "jsx" }] : [] };
  }
  if (deps.nuxt) return { framework: "Nuxt", targets: [], note: "Nuxt has no shared HTML file to edit; add the relay script to app.head.script in nuxt.config by hand." };

  // Everything else: every real page (one for a Vite/CRA single-page app, many for a plain site).
  const pages = [];
  for (const f of await projectFiles(root, [".html", ".htm"])) if (hasBody((await read(f)) || "")) pages.push({ file: f, kind: "html" });
  return { framework: pages.length > 1 ? "HTML pages" : "single page", targets: pages };
}

// ---------------------------------------------------------------- snippets

// Loads the toolbar only on localhost, so the snippet is harmless if it ships.
const loader = (port) =>
  `if (/^(localhost|127\\.0\\.0\\.1|\\[::1\\])$/.test(location.hostname)) { var s = document.createElement("script"); s.src = "http://localhost:${port}/relay.js"; document.body.appendChild(s); }`;

// Each snippet as lines, so it can go on its own indented lines or, when </body>
// shares a line with other markup, inline on that line.
const SNIPPETS = {
  html: (port) => [`<!-- relay:start -->`, `<script>${loader(port)}</script>`, `<!-- relay:end -->`],
  astro: (port) => [`<!-- relay:start -->`, `<script is:inline>${loader(port)}</script>`, `<!-- relay:end -->`],
  jsx: (port) => [`{/* relay:start */}`, `<script dangerouslySetInnerHTML={{ __html: ${JSON.stringify(loader(port))} }} />`, `{/* relay:end */}`],
  "next-app": (port) => [
    `{/* relay:start */}`,
    `{process.env.NODE_ENV === "development" && (`,
    `  <Script src="http://localhost:${port}/relay.js" strategy="afterInteractive" />`,
    `)}`,
    `{/* relay:end */}`,
  ],
};

function insert(src, kind, port) {
  const close = src.toLowerCase().lastIndexOf("</body>");
  if (close < 0) return null;
  const lineStart = src.lastIndexOf("\n", close) + 1;
  const before = src.slice(lineStart, close);
  const lines = SNIPPETS[kind](port);
  let out;
  if (/^\s*$/.test(before)) {
    // </body> on its own line: the snippet goes on its own lines, one level deeper.
    const indent = before + (before.includes("\t") ? "\t" : "  ");
    out = src.slice(0, lineStart) + lines.map((l) => indent + l).join("\n") + "\n" + src.slice(lineStart);
  } else {
    // </body> shares a line: keep the file's shape and put the snippet inline.
    out = src.slice(0, close) + lines.map((l) => l.trim()).join("") + src.slice(close);
  }
  if (kind === "next-app" && !/from\s+["']next\/script["']/.test(out)) {
    // After a leading "use client"/"use strict" directive if there is one.
    const directive = out.match(/^(\s*["']use [a-z]+["'];?\s*\n)/);
    const i = directive ? directive[0].length : 0;
    out = out.slice(0, i) + `import Script from "next/script"; // relay\n` + out.slice(i);
  }
  return out;
}

// Exact inverse of insert(): own-line blocks take their indentation and newline with
// them; inline blocks take nothing else.
function stripSnippet(src) {
  const block = (a, b) => new RegExp(`^[ \\t]*${a}[\\s\\S]*?${b}\\n|${a}[\\s\\S]*?${b}`, "gm");
  return src
    .replace(block("<!-- relay:start -->", "<!-- relay:end -->"), "")
    .replace(block("\\{\\/\\* relay:start \\*\\/\\}", "\\{\\/\\* relay:end \\*\\/\\}"), "")
    .replace(/^import Script from "next\/script"; \/\/ relay\n/m, "");
}

// ---------------------------------------------------------------- ports + launch.json

// Is anything listening on this port right now?
const listening = (port) =>
  new Promise((resolve) => {
    const sock = net.connect({ port, host: "127.0.0.1" });
    sock.setTimeout(300);
    sock.once("connect", () => (sock.destroy(), resolve(true)));
    sock.once("error", () => resolve(false));
    sock.once("timeout", () => (sock.destroy(), resolve(false)));
  });

// First port from 4400 that no other launch config claims and that is either free
// or already a relay serving this very project.
async function pickPort(taken) {
  for (let port = 4400; port < 4420; port++) {
    if (taken.has(port)) continue;
    if (!(await listening(port))) return port;
    const info = await fetch(`http://localhost:${port}/api/info`, { signal: AbortSignal.timeout(400) }).then((r) => r.json()).catch(() => null);
    if (info?.root === ROOT) return port;
  }
  return 4420;
}

async function readLaunch() {
  const text = await read(LAUNCH);
  if (!text) return { version: "0.0.1", configurations: [] };
  return JSON.parse(text);
}
const writeLaunch = async (cfg) => {
  await fs.mkdir(path.dirname(LAUNCH), { recursive: true });
  await fs.writeFile(LAUNCH, JSON.stringify(cfg, null, 2) + "\n");
};

// A dev-server config for the app itself, when the project has none yet.
async function guessAppConfig() {
  const pkg = JSON.parse((await read(path.join(ROOT, "package.json"))) || "null");
  const scripts = pkg?.scripts || {};
  const deps = { ...pkg?.dependencies, ...pkg?.devDependencies };
  const script = scripts.dev ? "dev" : scripts.start ? "start" : null;
  if (script) {
    const port = deps.next ? 3000 : deps.vite ? 5173 : deps["react-scripts"] ? 3000 : deps.astro ? 4321 : deps["@sveltejs/kit"] ? 5173 : 3000;
    return { name: "app", runtimeExecutable: "npm", runtimeArgs: ["run", script], port };
  }
  // A plain static site: serve it on the first free port from 5180.
  let port = 5180;
  while (port < 5200 && (await listening(port))) port++;
  return { name: "app", runtimeExecutable: "python3", runtimeArgs: ["-m", "http.server", String(port)], port };
}

// Relay for this project already answering on `port`?
const relayAt = (port) =>
  fetch(`http://localhost:${port}/api/info`, { signal: AbortSignal.timeout(400) }).then((r) => r.json()).catch(() => null);

// Start relay in the background (it outlives this script) and wait until it answers.
async function startRelay(port) {
  const running = await relayAt(port);
  if (running?.root === ROOT) {
    // Running for this project — but on the current code? If relay was updated since it
    // started, restart it so the canvas and server agree (e.g. undoing a deleted frame).
    const { codeVersion } = await import(pathToFileURL(path.resolve(path.dirname(RELAY_BIN), "../packages/server/src/code-version.js")).href).catch(() => ({}));
    const current = codeVersion ? codeVersion(path.resolve(path.dirname(RELAY_BIN), "..")) : String((await fs.stat(RELAY_BIN)).mtimeMs);
    if (running.code === current) return "already running";
    await fetch(`http://localhost:${port}/api/shutdown`, { method: "POST", signal: AbortSignal.timeout(800) }).catch(() => {});
    for (let i = 0; i < 40 && (await listening(port)); i++) await new Promise((r) => setTimeout(r, 50));
    if (await listening(port)) return "failed";
    out_restarted = true;
  }
  const log = await fs.open(path.join(os.tmpdir(), `relay-${port}.log`), "a");
  spawn(process.execPath, [RELAY_BIN, "--port", String(port), "--dir", ROOT], {
    cwd: ROOT,
    detached: true,
    stdio: ["ignore", log.fd, log.fd],
  }).unref();
  await log.close(); // relay has its own copy; left open, Node 25 fails the script on exit
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 50));
    if ((await relayAt(port))?.root === ROOT) return out_restarted ? "restarted (was running older code)" : "started";
  }
  return "failed";
}
let out_restarted = false;

// ---------------------------------------------------------------- update check
//
// Plugin installs live in Claude's plugin cache, in a folder named after the commit
// they were installed from. Compare that with the latest commit on GitHub (at most
// once a day, never slower than ~0.8s) so /relay:relay-on can mention an available update.
// Linked/git checkouts are skipped; those update with git.

const PLUGIN_ROOT = path.resolve(path.dirname(RELAY_BIN), "..");
const CHECK_CACHE = path.join(os.tmpdir(), "relay-update-check.json");

async function checkForUpdate() {
  const installed = path.basename(PLUGIN_ROOT);
  if (!/^[0-9a-f]{7,40}$/.test(installed)) return null; // not a plugin-cache install
  const manifest = JSON.parse((await read(path.join(PLUGIN_ROOT, ".claude-plugin", "plugin.json"))) || "{}");
  const repo = (manifest.repository || "").match(/github\.com\/([^/]+\/[^/.]+)/)?.[1];
  if (!repo) return null;

  let latest = null;
  const cached = JSON.parse((await read(CHECK_CACHE)) || "null");
  if (cached?.repo === repo && Date.now() - cached.at < 24 * 3600 * 1000) latest = cached.latest;
  else {
    latest = await fetch(`https://api.github.com/repos/${repo}/commits/HEAD`, {
      headers: { Accept: "application/vnd.github.sha", "User-Agent": "relay" },
      signal: AbortSignal.timeout(800),
    })
      .then((r) => (r.ok ? r.text() : null))
      .catch(() => null);
    if (latest) await fs.writeFile(CHECK_CACHE, JSON.stringify({ repo, latest, at: Date.now() })).catch(() => {});
  }
  if (!latest) return null;
  return {
    available: !latest.startsWith(installed),
    installed,
    latest: latest.slice(0, 12),
    how: "Claude app: Settings → Plugins → Relay → Update. Claude Code: /plugin → Installed → relay → Update now.",
  };
}

// ---------------------------------------------------------------- add

async function add() {
  const updating = checkForUpdate(); // runs alongside everything else
  const out = { root: ROOT, framework: null, files: [], inserted: 0, relay: null, relayPort: 4400, canvas: null, appConfig: null, appPort: null, appRunning: false, addedAppConfig: false, update: null, notes: [] };
  if (NOT_PROJECTS.has(ROOT)) {
    out.notes.push(`${ROOT} isn't a project folder; run with --dir <project>.`);
    return out;
  }

  // 1. launch.json: relay entry (+ the app's own, if missing)
  const cfg = await readLaunch();
  const others = cfg.configurations.filter((c) => c.name !== "relay");
  out.relayPort = await pickPort(new Set(others.map((c) => c.port)));
  const relay = {
    name: "relay",
    runtimeExecutable: "node",
    runtimeArgs: [RELAY_BIN, "--port", String(out.relayPort), "--dir", ROOT],
    port: out.relayPort,
  };
  let app = others[0];
  if (!app && SESSION !== ROOT) {
    out.notes.push(`This session is open in ${SESSION}, not the project; start the app's dev server yourself or open it with preview_start {url}.`);
  } else if (!app) {
    app = await guessAppConfig();
    out.addedAppConfig = true;
    out.notes.push(`Added a guessed "app" dev-server config (${app.runtimeExecutable} ${app.runtimeArgs.join(" ")}, port ${app.port}); check it if the app doesn't open.`);
  }
  cfg.configurations = [...(out.addedAppConfig ? [app] : others), relay];
  await writeLaunch(cfg);
  out.appConfig = app?.name || null;
  out.appPort = app?.port || null;

  // 2. the toolbar, in the shared layout (or on every page of a plain site)
  const { framework, targets, note } = await detect(ROOT);
  out.framework = framework;
  if (note) out.notes.push(note);
  if (!targets.length && !note) out.notes.push("Found no page or layout with a </body> to add the toolbar to; add the snippet by hand.");
  for (const t of targets) {
    const src = await read(t.file);
    out.files.push(rel(ROOT, t.file));
    if (src.includes(START)) {
      // Already there; just keep its port in step with launch.json.
      const next = src.replace(/localhost:\d{2,5}\/relay\.js/g, `localhost:${out.relayPort}/relay.js`);
      if (next !== src) await fs.writeFile(t.file, next);
      continue;
    }
    const next = insert(src, t.kind, out.relayPort);
    if (next == null) {
      out.notes.push(`${rel(ROOT, t.file)} has no </body>; add the snippet by hand.`);
      continue;
    }
    await fs.writeFile(t.file, next);
    out.inserted++;
  }
  if (targets.length && !out.inserted) out.notes.push("Toolbar already on every page; nothing new to add.");

  // 3. relay itself, running in the background, and whether the app is up.
  out.relay = await startRelay(out.relayPort);
  if (out.relay === "failed") out.notes.push(`relay didn't start; see ${path.join(os.tmpdir(), `relay-${out.relayPort}.log`)}.`);
  out.canvas = `http://localhost:${out.relayPort}/`;
  out.appRunning = out.appPort ? await listening(out.appPort) : false;
  out.update = await updating;
  return out;
}

// Running relay servers (from launch.json, plus the default ports) and the project each serves.
async function runningServers() {
  const ports = new Set([4400, 4401]);
  const cfg = JSON.parse((await read(LAUNCH)) || "null");
  for (const c of cfg?.configurations || []) if (c.name === "relay" && c.port) ports.add(c.port);
  const found = [];
  for (const port of ports) {
    try {
      const info = await fetch(`http://localhost:${port}/api/info`, { signal: AbortSignal.timeout(400) }).then((r) => r.json());
      if (info?.root) found.push({ ...info, port });
    } catch {} // nothing on that port
  }
  return found;
}

// Every file in the project carrying relay markers, wherever /relay put them.
async function removeSnippets(root) {
  if (NOT_PROJECTS.has(root)) return [];
  const removed = [];
  for (const f of await projectFiles(root, [".html", ".htm", ".astro", ".tsx", ".jsx", ".js", ".ts", ".vue", ".svelte"])) {
    const src = await read(f);
    if (!src || !src.includes(START)) continue;
    await fs.writeFile(f, stripSnippet(src));
    removed.push(f);
  }
  return removed;
}

async function removeLaunchConfig(dir) {
  const launch = path.join(dir, ".claude", "launch.json");
  const text = await read(launch);
  if (!text) return false;
  const cfg = JSON.parse(text);
  const before = cfg.configurations.length;
  cfg.configurations = cfg.configurations.filter((c) => c.name !== "relay");
  if (cfg.configurations.length === before) return false;
  if (cfg.configurations.length) await fs.writeFile(launch, JSON.stringify(cfg, null, 2) + "\n");
  else await fs.rm(launch);
  return true;
}

async function off() {
  const out = { root: ROOT, removedFrom: [], launchUpdated: false, toolbarsHidden: 0, turnedOff: [], found: false, notes: [] };
  const servers = await runningServers();

  // Only the relay that belongs here: the one this session's launch config starts,
  // or one serving this folder. Other projects' relays (and the demo) are left alone.
  const cfg = JSON.parse((await read(LAUNCH)) || "null");
  const myPorts = new Set((cfg?.configurations || []).filter((c) => c.name === "relay").map((c) => c.port));
  let targets = servers.filter((s) => s.root === ROOT || myPorts.has(s.port));
  if (!targets.length && dirFlag < 0 && servers.length === 1) targets = servers; // the only one running
  if (!targets.length && servers.length > 1)
    out.notes.push(`Several relays are running (${servers.map((s) => `${s.root} on ${s.port}`).join("; ")}) and none belongs to this folder. Run off with --dir <project>.`);
  out.turnedOff = targets.map((s) => ({ port: s.port, root: s.root }));

  // 1. Take toolbars off open pages immediately, then stop that relay.
  for (const s of targets) {
    try {
      const r = await fetch(`http://localhost:${s.port}/api/off`, { method: "POST", signal: AbortSignal.timeout(400) }).then((r) => r.json());
      out.toolbarsHidden += r.pages || 0;
      await fetch(`http://localhost:${s.port}/api/shutdown`, { method: "POST", signal: AbortSignal.timeout(400) });
    } catch {}
  }

  // 2. Remove the snippet from the project(s), and the relay entry from launch configs.
  const roots = [...new Set([ROOT, ...targets.map((s) => s.root)])];
  for (const root of roots) out.removedFrom.push(...(await removeSnippets(root)).map((f) => rel(root, f)));
  for (const dir of new Set([SESSION, ...roots])) out.launchUpdated = (await removeLaunchConfig(dir)) || out.launchUpdated;

  out.found = out.removedFrom.length > 0 || out.launchUpdated || targets.length > 0;
  const demo = path.resolve(path.dirname(RELAY_BIN), "../example");
  if (targets.some((s) => s.root === demo)) out.notes.push("relay's own demo adds the toolbar when it serves the page; stop `npm run demo` to turn it off for good.");
  if (!out.found && !out.notes.length) out.notes.push(`relay isn't set up in ${ROOT} and no relay server is running, so there was nothing to turn off.`);
  else if (out.found) out.notes.push("The <project>.relay/ canvas folder was left in place.");
  return out;
}

// ---------------------------------------------------------------- rename-snapshots
//
// `snapshots` prints a compact digest of each snapshot for naming: its current name,
// page, address, and what the frozen page shows (title, headings, the active tab or nav
// item, any open dialog, main buttons), plus its annotations. `rename <file>` applies a
// { id: "new name" } map, through the running relay when there is one (open canvases
// update), otherwise straight into the snapshot records.

async function relayDir(root) {
  const named = path.join(root, `${path.basename(root)}.relay`);
  if (await exists(path.join(named, "canvas.json")) || (await fs.stat(path.join(named, "snaps")).catch(() => null))) return named;
  for (const e of await fs.readdir(root, { withFileTypes: true }).catch(() => [])) {
    if (e.isDirectory() && e.name.endsWith(".relay")) return path.join(root, e.name);
  }
  return null;
}

const decode = (t) =>
  t.replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n));
const textOf = (h) => decode(h.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
const uniq = (list, n) => [...new Set(list.filter(Boolean))].slice(0, n);

// What a frozen page shows, in a few short lists (regex over the HTML; no parser needed).
function digestHtml(html) {
  const body = html
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<template[\s\S]*?<\/template>/gi, "")
    .replace(/<svg[\s\S]*?<\/svg>/gi, "")
    .replace(/<iframe[^>]*srcdoc="[^"]*"[^>]*>/gi, "<iframe>");
  // What isn't showing doesn't describe the state: drop hidden elements (approximate,
  // to the first matching closing tag) for everything but the dialog check below.
  const shown = body.replace(/<(\w+)\b[^>]*(?:\shidden(?:[\s=>])|aria-hidden="true"|style="[^"]*display:\s*none)[^>]*>[\s\S]*?<\/\1>/gi, "");
  const all = (re, from = shown) => [...from.matchAll(re)].map((m) => textOf(m[1] || m[2] || "")).filter((t) => t && t.length < 120);
  const title = textOf((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || "");
  const headings = uniq(all(/<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/gi), 6);
  // Active tabs / nav items: aria-current, aria-selected, aria-pressed, or an active-ish class.
  const active = uniq(
    all(/<(?:a|button|li|div|span)\b[^>]*(?:aria-current="(?!false)[^"]*"|aria-selected="true"|aria-pressed="true"|class="[^"]*\b(?:active|selected|is-active|current|on)\b[^"]*")[^>]*>([\s\S]*?)<\/(?:a|button|li|div|span)>/gi),
    6,
  );
  // Open dialogs, drawers, popovers, menus: a <dialog open>, a dialog/menu role, or a
  // modal/drawer/popover/sheet that isn't hidden. Named by its id or class and opening text.
  const dialogs = uniq(
    [...shown.matchAll(/<(dialog|div|aside|section)\b([^>]*)>([\s\S]{0,400})/gi)]
      .filter(([, tag, attrs]) =>
        (tag.toLowerCase() === "dialog" && /\sopen\b/i.test(attrs)) ||
        /role="(?:dialog|alertdialog|menu)"/i.test(attrs) ||
        /(?:class|id)="[^"]*\b(?:modal|drawer|popover|dropdown|sheet|dialog|overlay)\b[^"]*"/i.test(attrs),
      )
      .map(([, , attrs, inner]) => {
        const kind = (attrs.match(/(?:id|class)="([^"]*\b(?:modal|drawer|popover|dropdown|sheet|dialog|overlay|menu)[^"\s]*)/i) || [])[1] || "dialog";
        return `${kind}: ${textOf(inner.replace(/<[^>]*$/, "")).slice(0, 80)}`; // (a cut-off tag at the end isn't text)
      }),
    3,
  );
  const buttons = uniq(all(/<button\b[^>]*>([\s\S]*?)<\/button>/gi), 10);
  const fields = uniq([...shown.matchAll(/<input\b[^>]*\b(?:value|placeholder)="([^"]{1,60})"/gi)].map((m) => decode(m[1])), 6);
  const text = textOf(shown.replace(/<head[\s\S]*?<\/head>/i, "")).slice(0, 280);
  return { title, headings, active, dialogs, buttons, fields, text };
}

async function snapshotsDigest() {
  const dir = await relayDir(ROOT);
  if (!dir) return { found: false, notes: [`No relay canvas in ${ROOT}. Run with --dir <project>.`] };
  const canvas = JSON.parse((await read(path.join(dir, "canvas.json"))) || "{}");
  const pages = Array.isArray(canvas.pages) ? canvas.pages : [{ name: "Page 1", layout: canvas.layout || {}, annotations: canvas.annotations || [] }];
  const pageOf = new Map();
  const notes = new Map();
  for (const p of pages) {
    for (const id of Object.keys(p.layout || {})) pageOf.set(id, p.name);
    for (const a of p.annotations || []) {
      const pts = a.type === "arrow" ? [a.from, a.to] : [a.at];
      for (const pt of pts) if (pt?.snap && a.text) (notes.get(pt.snap) || notes.set(pt.snap, []).get(pt.snap)).push(`${a.text.trim().replace(/\s+/g, " ").slice(0, 160)}${pt.label ? ` [on ${pt.label}]` : ""}`);
    }
  }
  const files = (await fs.readdir(path.join(dir, "snaps")).catch(() => [])).filter((f) => f.endsWith(".json"));
  const metas = (await Promise.all(files.map((f) => read(path.join(dir, "snaps", f)).then((t) => JSON.parse(t || "null")).catch(() => null)))).filter(Boolean);
  metas.sort((a, b) => (a.createdAt || "").localeCompare(b.createdAt || ""));
  const count = new Map();
  for (const m of metas) count.set(m.label || m.title || "", (count.get(m.label || m.title || "") || 0) + 1);
  const snapshots = [];
  for (const m of metas) {
    const html = (await read(path.join(dir, "snaps", `${m.id}.html`))) || "";
    const name = m.label || "";
    // Generic: no name of its own, just the page title, a placeholder, or shared with others.
    const generic = !name || name === m.title || /^(untitled|snapshot|screenshot|page \d+)$/i.test(name) || count.get(name || m.title || "") > 1;
    let where = m.url;
    try {
      const u = new URL(m.url);
      where = u.pathname + u.search + u.hash;
    } catch {}
    snapshots.push({
      id: m.id,
      name: name || null,
      generic,
      page: pageOf.get(m.id) || null,
      url: where,
      viewport: m.viewport ? `${m.viewport.w}×${m.viewport.h}` : null,
      ...digestHtml(html),
      annotations: notes.get(m.id) || [],
    });
  }
  return { found: true, dir: rel(ROOT, dir), snapshots };
}

async function renameSnapshots() {
  const file = args[1] && !args[1].startsWith("--") ? args[1] : null;
  const input = file ? await read(path.resolve(file)) : await new Promise((res) => {
    let t = "";
    process.stdin.on("data", (d) => (t += d)).on("end", () => res(t));
  });
  const names = JSON.parse(input || "{}");
  const out = { renamed: [], failed: [], via: null };
  const dir = await relayDir(ROOT);
  const server = (await runningServers()).find((s) => s.root === ROOT);
  out.via = server ? `relay on port ${server.port}` : "the snapshot files (relay isn't running)";
  for (const [id, raw] of Object.entries(names)) {
    const label = String(raw).replace(/\s+/g, " ").trim().slice(0, 200);
    if (!/^[a-z0-9-]+$/.test(id) || !label) {
      out.failed.push({ id, why: "bad id or empty name" });
      continue;
    }
    try {
      if (server) {
        const r = await fetch(`http://localhost:${server.port}/api/snapshots/${id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ label }),
        });
        if (!r.ok) throw new Error(`relay said ${r.status}`);
      } else {
        const f = path.join(dir, "snaps", `${id}.json`);
        const m = JSON.parse(await fs.readFile(f, "utf8"));
        m.label = label;
        await fs.writeFile(f, JSON.stringify(m, null, 2));
      }
      out.renamed.push({ id, name: label });
    } catch (e) {
      out.failed.push({ id, why: e.message });
    }
  }
  return out;
}

// ---------------------------------------------------------------- sim: snap the iOS Simulator
//
// Screenshots a booted iOS Simulator and adds it to this project's relay canvas as an
// image snapshot, shown at the phone's size in points. For apps that aren't web pages
// (Flutter, SwiftUI, React Native), where the toolbar can't go.

const flagValue = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const FLAGS = new Set(["--dir", "--device", "--page", "--scale"]);
const words = () => args.slice(1).filter((a, i, all) => !a.startsWith("--") && !FLAGS.has(all[i - 1]));

const simctl = async (...a) => (await run_("xcrun", ["simctl", ...a], { maxBuffer: 64 * 1024 * 1024 })).stdout;

// The device's screen scale (3 for most iPhones, 2 for iPads), from its device type's
// capabilities; a guess from the screenshot's width if that can't be read.
async function screenScale(device, width) {
  try {
    const types = JSON.parse(await simctl("list", "devicetypes", "-j")).devicetypes;
    const type = types.find((t) => t.identifier === device.deviceTypeIdentifier);
    const plist = path.join(type.bundlePath, "Contents/Resources/capabilities.plist");
    const json = JSON.parse((await run_("plutil", ["-convert", "json", "-o", "-", plist])).stdout);
    const find = (o) => {
      if (!o || typeof o !== "object") return undefined;
      if (Number(o.ArtworkDeviceScaleFactor) > 0) return Number(o.ArtworkDeviceScaleFactor);
      for (const v of Object.values(o)) {
        const f = find(v);
        if (f) return f;
      }
    };
    const scale = find(json);
    if (scale) return scale;
  } catch {} // fall through to the guess
  return /iPad/i.test(device.name) ? 2 : width >= 1000 ? 3 : 2;
}

// ---------------------------------------------------------------- the simulator probe
//
// relay's UI-test runner (ios/probe) reads the element tree of the app in front, so a
// comment on a simulator snap can pin to a button or row. Built once with Xcode into
// ~/Library/Caches/relay/probe; one runner per simulator then stays up in the background
// and answers each snap in well under a second (it stops itself after 20 idle minutes).

const PROBE_SRC = path.resolve(path.dirname(RELAY_BIN), "../ios/probe");
const PROBE_CACHE = path.join(HOME, "Library", "Caches", "relay", "probe");
const PROBE_FILES = ["project.yml", "RelayProbe.xcodeproj/project.pbxproj", "Probe/Probe.swift", "Host/HostApp.swift"];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function probeBuild() {
  const { createHash } = await import("node:crypto");
  const hash = createHash("sha256");
  for (const f of PROBE_FILES) hash.update(f).update((await read(path.join(PROBE_SRC, f))) ?? "missing");
  const want = hash.digest("hex");
  const stamp = path.join(PROBE_CACHE, "built.txt");
  const products = path.join(PROBE_CACHE, "Build", "Products");
  const xctestrun = async () => {
    const f = (await fs.readdir(products).catch(() => [])).find((n) => n.endsWith(".xctestrun"));
    return f ? path.join(products, f) : null;
  };
  const built = await xctestrun();
  if (built && (await read(stamp)) === want) return { xctestrun: built, rebuilt: false };
  await fs.mkdir(PROBE_CACHE, { recursive: true });
  await run_("xcodebuild", ["build-for-testing", "-project", path.join(PROBE_SRC, "RelayProbe.xcodeproj"), "-scheme", "RelayProbe", "-destination", "generic/platform=iOS Simulator", "-derivedDataPath", PROBE_CACHE, "-quiet"], { maxBuffer: 64 * 1024 * 1024, timeout: 300_000 });
  await fs.writeFile(stamp, want);
  return { xctestrun: await xctestrun(), rebuilt: true };
}

async function probeAlive(dir) {
  const st = await fs.stat(path.join(dir, "alive")).catch(() => null);
  return !!st && Date.now() - st.mtimeMs < 3000;
}

// The element tree of the app in front on simulator `udid`: { bundle, screen, tree }.
// With `full`, the runner scrolls the app's main list to the end and also answers
// `image`, the stitched full-height PNG (and scrolls back).
async function probeElements(udid, { full = false } = {}) {
  const { xctestrun, rebuilt } = await probeBuild();
  const dir = path.join(PROBE_CACHE, "run", udid);
  await fs.mkdir(dir, { recursive: true });
  if (rebuilt && (await probeAlive(dir))) {
    // A runner from the old build: stop it and start the new one.
    await fs.writeFile(path.join(dir, "stop"), "");
    for (let i = 0; i < 50 && (await probeAlive(dir)); i++) await sleep(100);
  }
  if (!(await probeAlive(dir))) {
    // One runner per simulator: end any left over (one that didn't stop in time, or a
    // launch that half failed) so an old build can't answer the requests.
    await new Promise((done) => spawn("pkill", ["-f", `id=${udid} -only-testing:RelayProbe/Probe/testServe`]).on("close", done).on("error", done));
    await fs.rm(path.join(dir, "stop"), { force: true });
    await fs.rm(path.join(dir, "alive"), { force: true });
    const log = await fs.open(path.join(dir, "runner.log"), "w");
    spawn("xcodebuild", ["test-without-building", "-xctestrun", xctestrun, "-destination", `id=${udid}`, "-only-testing:RelayProbe/Probe/testServe"], {
      env: { ...process.env, TEST_RUNNER_RELAY_DIR: dir },
      detached: true,
      stdio: ["ignore", log.fd, log.fd],
    }).unref();
    await log.close();
    for (let i = 0; i < 900 && !(await probeAlive(dir)); i++) await sleep(100);
    if (!(await probeAlive(dir))) throw new Error(`the element reader didn't start; see ${path.join(dir, "runner.log")}`);
  }
  const list = await simctl("spawn", udid, "launchctl", "list");
  const bundles = [...list.matchAll(/^\s*\d+\s+\S+\s+UIKitApplication:([^\[\s]+)\[/gm)].map((m) => m[1]);
  const id = `${Date.now()}-${process.pid}`;
  const image = path.join(dir, `full-${id}.png`);
  // Written whole, then renamed: the runner watches for req-*.json and mustn't read half a file.
  await fs.writeFile(path.join(dir, `req-${id}.tmp`), JSON.stringify({ bundles, ...(full ? { full: true, image } : {}) }));
  await fs.rename(path.join(dir, `req-${id}.tmp`), path.join(dir, `req-${id}.json`));
  const res = path.join(dir, `res-${id}.json`);
  for (let i = 0; i < (full ? 1200 : 150); i++) {
    const text = await read(res);
    if (text) {
      await fs.rm(res, { force: true });
      const out = JSON.parse(text);
      if (out.error) throw new Error(out.error);
      return out;
    }
    await sleep(100);
  }
  await fs.rm(path.join(dir, `req-${id}.json`), { force: true });
  throw new Error("the element reader didn't answer in time");
}

// The relay for this project: the one already running, or a new one in the background.
async function relayForProject() {
  for (const s of await runningServers()) if (s.root === ROOT) return { port: s.port, status: "already running" };
  for (let port = 4400; port < 4420; port++) {
    const info = await relayAt(port);
    if (info?.root === ROOT) return { port, status: "already running" };
  }
  const cfg = await readLaunch();
  const others = cfg.configurations.filter((c) => c.name !== "relay");
  const port = await pickPort(new Set(others.map((c) => c.port)));
  cfg.configurations = [...others, { name: "relay", runtimeExecutable: "node", runtimeArgs: [RELAY_BIN, "--port", String(port), "--dir", ROOT], port }];
  await writeLaunch(cfg);
  return { port, status: await startRelay(port) };
}

async function simSnap() {
  const out = { ok: false, id: null, label: null, device: null, runtime: null, image: null, screen: null, page: null, relay: null, canvas: null, notes: [] };
  if (process.platform !== "darwin") {
    out.notes.push("The iOS Simulator only runs on macOS.");
    return out;
  }
  if (NOT_PROJECTS.has(ROOT)) {
    out.notes.push(`${ROOT} isn't a project folder; run with --dir <project>.`);
    return out;
  }
  let list;
  try {
    list = JSON.parse(await simctl("list", "devices", "booted", "-j")).devices;
  } catch (e) {
    out.notes.push(`Couldn't run xcrun simctl (${e.message.split("\n")[0]}). Is Xcode installed?`);
    return out;
  }
  const booted = Object.entries(list).flatMap(([runtime, ds]) => ds.filter((d) => d.state === "Booted").map((d) => ({ ...d, runtime })));
  const want = flagValue("--device");
  const matches = want ? booted.filter((d) => d.udid === want || d.name.toLowerCase() === want.toLowerCase()) : booted;
  out.booted = booted.map((d) => d.name);
  if (!booted.length) {
    out.notes.push("No simulator is running. Start the app in the iOS Simulator first.");
    return out;
  }
  if (!matches.length) {
    out.notes.push(`No running simulator is called "${want}". Running: ${out.booted.join(", ")}.`);
    return out;
  }
  if (matches.length > 1) {
    out.notes.push(`Several simulators are running (${out.booted.join(", ")}); pick one with --device "<name>".`);
    return out;
  }
  const device = matches[0];
  // "com.apple.CoreSimulator.SimRuntime.iOS-27-2" → "iOS 27.2"
  out.runtime = device.runtime.split(".").pop().replace(/^([a-zA-Z]+)-(\d+)-(\d+)$/, "$1 $2.$3").replace(/-/g, " ");
  out.device = device.name;

  // --full: the whole scrolled screen, stitched by relay's probe, which also reads the
  // elements. Without it (or if that fails), the screen as it is.
  let bytes = null;
  let elements = null;
  if (args.includes("--full")) {
    try {
      elements = await probeElements(device.udid, { full: true });
      bytes = await fs.readFile(elements.image);
      await fs.rm(elements.image, { force: true });
      out.full = { steps: elements.steps };
    } catch (e) {
      elements = null;
      out.notes.push(`Couldn't capture the full page, so snapped the screen as it is: ${String(e.message).split("\n")[0]}`);
    }
  }
  if (!bytes) {
    const shot = path.join(os.tmpdir(), `relay-sim-${process.pid}-${Date.now()}.png`);
    try {
      await simctl("io", device.udid, "screenshot", "--type=png", shot);
      bytes = await fs.readFile(shot);
    } catch (e) {
      out.notes.push(`Couldn't take the screenshot (${e.message.split("\n")[0]}).`);
      return out;
    } finally {
      await fs.rm(shot, { force: true });
    }
  }
  const width = bytes.readUInt32BE(16);
  const scale = Number(flagValue("--scale")) || (await screenScale(device, width));

  // The app's elements, so comments can pin to them; the snap still goes without them.
  if (!elements && !args.includes("--no-elements")) {
    try {
      elements = await probeElements(device.udid);
    } catch (e) {
      out.notes.push(`Snapped without elements (comments pin to a spot instead): ${String(e.message).split("\n")[0]}`);
    }
  }
  out.app = elements?.bundle || null;

  const relay = await relayForProject();
  out.relay = relay.status;
  out.canvas = `http://localhost:${relay.port}/`;
  if (relay.status === "failed") {
    out.notes.push(`relay didn't start; see ${path.join(os.tmpdir(), `relay-${relay.port}.log`)}.`);
    return out;
  }

  // --page takes a canvas page's name or id.
  let page;
  const pageWant = flagValue("--page");
  if (pageWant) {
    const doc = await fetch(`${out.canvas}api/canvas`).then((r) => r.json()).catch(() => null);
    const p = doc?.pages?.find((p) => p.id === pageWant) || doc?.pages?.find((p) => (p.name || "").toLowerCase() === pageWant.toLowerCase());
    if (p) page = p.id;
    else out.notes.push(`No canvas page called "${pageWant}"; snapped onto the current page.`);
  }

  const label = words().join(" ").trim();
  const res = await fetch(`${out.canvas}api/snapshots`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      image: bytes.toString("base64"),
      scale,
      elements,
      // The title is the app's name (its root element's label) when the probe read it.
      meta: { title: elements?.tree?.label || device.name, label, source: `${device.name} · ${out.runtime}`, ...(page ? { page } : {}) },
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok && res.status !== 202) {
    out.notes.push(`relay refused the snapshot: ${body.error || res.status}`);
    return out;
  }
  if (body.queued) out.notes.push(`Saved, but not uploaded to the cloud yet (${body.error}); relay will retry.`);
  Object.assign(out, { ok: true, id: body.id, label: label || null, image: body.image, elements: body.image?.elements || 0, screen: body.viewport, page: page || null, cloud: body.cloud || null });
  return out;
}

// relay's own modules (cloud sign-in and links), next to bin/relay.js.
const serverModule = (name) => import(pathToFileURL(path.resolve(path.dirname(RELAY_BIN), "../packages/server/src", name)).href);

// Where this folder's snaps go: its own canvas, or the cloud project it's linked to.
async function snapTarget() {
  const { linkFor, projectUrl } = await serverModule("cloud-link.js");
  const link = await linkFor(ROOT);
  return link ? { kind: "cloud", projectId: link.projectId, name: link.name, url: projectUrl(link) } : { kind: "local" };
}

// The cloud projects the relay CLI's sign-in can add snapshots to.
async function simProjects() {
  const out = { signedIn: false, cloud: null, projects: [], target: await snapTarget(), notes: [] };
  const { readAuth, cloudFetch } = await serverModule("cloud-config.js");
  const auth = await readAuth().catch(() => null);
  if (!auth) {
    out.notes.push("Not signed in to relay cloud. Run `relay login` to snap into a cloud project.");
    return out;
  }
  out.cloud = auth.url;
  try {
    const me = await cloudFetch(auth, "/api/me");
    out.signedIn = true;
    out.projects = me.teams.filter((t) => t.role !== "commenter").flatMap((t) => t.projects.map((p) => ({ id: p.id, name: p.name, team: t.name })));
  } catch (e) {
    out.notes.push(e.status === 401 ? "Your relay sign-in has expired. Run `relay login`." : `Couldn't reach relay cloud (${e.message}).`);
  }
  return out;
}

// Point this folder's snaps at a cloud project (by id or name), or back at its own canvas
// ("local"). The running relay follows straight away: it reads the link on every request.
async function simTarget() {
  const want = words()[0];
  const { setLink } = await serverModule("cloud-link.js");
  if (!want) return { ok: false, target: await snapTarget(), notes: ["Say which project: a cloud project's id or name, or local."] };
  if (want === "local") {
    await setLink(ROOT, null);
    return { ok: true, target: await snapTarget(), notes: [] };
  }
  const list = await simProjects();
  const project = list.projects.find((p) => p.id === want) || list.projects.find((p) => p.name.toLowerCase() === want.toLowerCase());
  if (!project) return { ok: false, target: list.target, notes: list.notes.length ? list.notes : [`No cloud project "${want}" you can add snapshots to.`] };
  await setLink(ROOT, { url: list.cloud, projectId: project.id, name: project.name });
  return { ok: true, target: await snapTarget(), notes: [] };
}

// What a Snap button needs to know, quickly and without starting anything: the running
// simulators, whether this folder uses relay, its relay (if running) and canvas pages.
async function simStatus() {
  // `project`: this folder already uses relay (it has a .relay folder), so a band may
  // offer to snap into it; a folder that never has shouldn't get one by a stray click.
  const target = await snapTarget();
  const out = { project: !!(await relayDir(ROOT)) || target.kind === "cloud", target, booted: [], relay: null, canvas: null, pages: [], activePage: null };
  if (process.platform !== "darwin") return out;
  try {
    const list = JSON.parse(await simctl("list", "devices", "booted", "-j")).devices;
    out.booted = Object.values(list).flat().filter((d) => d.state === "Booted").map((d) => ({ name: d.name, udid: d.udid }));
  } catch {} // no Xcode: nothing running
  let port = null;
  for (const s of await runningServers()) if (s.root === ROOT) port = s.port;
  for (let p = 4400; !port && p < 4420; p++) if ((await listening(p)) && (await relayAt(p))?.root === ROOT) port = p;
  if (port) {
    out.relay = port;
    out.canvas = `http://localhost:${port}/`;
    const doc = await fetch(`http://localhost:${port}/api/canvas`, { signal: AbortSignal.timeout(800) }).then((r) => r.json()).catch(() => null);
    out.pages = (doc?.pages || []).map((p) => ({ id: p.id, name: p.name || "Untitled" }));
    out.activePage = doc?.activePage || null;
  }
  if (target.kind === "cloud") {
    out.canvas = target.url; // the canvas lives in the cloud
    if (!port) {
      const { linkFor, cloudPages } = await serverModule("cloud-link.js");
      const doc = await cloudPages(await linkFor(ROOT)).catch(() => null);
      out.pages = (doc?.pages || []).map((p) => ({ id: p.id, name: p.name || "Untitled" }));
      out.activePage = doc?.activePage || null;
    }
  }
  return out;
}

const run = { add, off, snapshots: snapshotsDigest, rename: renameSnapshots, sim: simSnap, "sim-status": simStatus, "sim-projects": simProjects, "sim-target": simTarget }[cmd];
if (!run) {
  console.error(`Unknown command "${cmd}". Use add, off, sim, snapshots or rename.`);
  process.exit(1);
}
console.log(JSON.stringify(await run(), null, 2));
