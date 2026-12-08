// Test helpers: a throwaway project folder with relay running on it, and a tiny
// headless-Chrome driver over the DevTools protocol (no dependencies, like relay).

import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import { existsSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { fileURLToPath } from "node:url";

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const freePort = () =>
  new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
    s.on("error", reject);
  });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Starts relay on a fresh temp project. `fixture` (optional) is a canvas.json object.
export async function startRelay({ fixture, env = {} } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "relay-test-"));
  const project = path.join(root, "proj");
  await fs.mkdir(project);
  if (fixture) {
    await fs.mkdir(path.join(project, "proj.relay", "snaps"), { recursive: true });
    await fs.writeFile(path.join(project, "proj.relay", "canvas.json"), JSON.stringify(fixture));
  }
  const port = await freePort();
  const proc = spawn(process.execPath, [path.join(REPO, "bin/relay.js"), "--dir", project, "--port", String(port)], {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, RELAY_CHROME: "none", ...env }, // no pictures unless a test asks (a missing path would fall back to the real Chrome)
  });
  let log = "";
  proc.stdout.on("data", (d) => (log += d));
  proc.stderr.on("data", (d) => (log += d));
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    const ok = await fetch(`${base}/api/info`).then((r) => r.ok, () => false);
    if (ok) break;
    if (i > 100) throw new Error(`relay didn't start:\n${log}`);
    await sleep(50);
  }
  const api = async (method, p, body, headers = {}) => {
    const r = await fetch(base + p, {
      method,
      headers: { "Content-Type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}
    return { status: r.status, json, text };
  };
  return {
    base,
    port,
    project,
    dir: path.join(project, "proj.relay"),
    api,
    log: () => log,
    snap: (meta = {}, html = "<!doctype html><html><body><h1>Hello</h1></body></html>") =>
      api("POST", "/api/snapshots", { html, meta: { url: "http://localhost:3000/", title: "Test", viewport: { w: 800, h: 600 }, docHeight: 600, ...meta } }).then((r) => r.json),
    async stop() {
      proc.kill();
      await new Promise((r) => (proc.exitCode !== null ? r() : proc.on("exit", r)));
      rmSync(root, { recursive: true, force: true });
    },
  };
}

// ------------------------------------------------------------------ headless Chrome

const CHROMES = [
  process.env.RELAY_TEST_CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  `${process.env.PROGRAMFILES}\\Google\\Chrome\\Application\\chrome.exe`,
  `${process.env["PROGRAMFILES(X86)"]}\\Microsoft\\Edge\\Application\\msedge.exe`,
].filter(Boolean);
export const chromePath = CHROMES.find((p) => existsSync(p)) || null;

export async function launchChrome() {
  if (!chromePath) throw new Error("No Chrome found (set RELAY_TEST_CHROME)");
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), "relay-test-chrome-"));
  const proc = spawn(chromePath, [
    "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run",
    "--no-default-browser-check", "--disable-extensions", "--window-size=1400,900", "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] });
  const wsUrl = await new Promise((resolve, reject) => {
    let err = "";
    const t = setTimeout(() => reject(new Error("Chrome didn't start")), 15000);
    proc.stderr.on("data", (d) => {
      err += d;
      const m = err.match(/DevTools listening on (ws:\/\/\S+)/);
      if (m) clearTimeout(t), resolve(m[1]);
    });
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

  async function newPage(url) {
    const { targetId } = await send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    const s = (m, p) => send(m, p, sessionId);
    const errors = [];
    listeners.add((msg) => {
      if (msg.sessionId !== sessionId) return;
      if (msg.method === "Runtime.exceptionThrown") errors.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
      if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") errors.push(msg.params.args.map((a) => a.value ?? a.description).join(" "));
    });
    await s("Page.enable");
    await s("Runtime.enable");
    await s("Emulation.setDeviceMetricsOverride", { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });
    const page = {
      errors,
      // The raw protocol for this page, in the shape packages/server/src/picture.js takes.
      cdp: {
        send: s,
        on(event, fn) {
          const h = (msg) => msg.sessionId === sessionId && msg.method === event && fn(msg.params);
          listeners.add(h);
          return () => listeners.delete(h);
        },
      },
      async goto(u) {
        const loaded = new Promise((r) => {
          const on = (msg) => msg.sessionId === sessionId && msg.method === "Page.loadEventFired" && (listeners.delete(on), r());
          listeners.add(on);
        });
        await s("Page.navigate", { url: u });
        await loaded;
      },
      async eval(fn, ...args) {
        const expression = `(${fn})(...${JSON.stringify(args)})`;
        const { result, exceptionDetails } = await s("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
        if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
        return result.value;
      },
      async waitFor(fn, { timeout = 5000, args = [] } = {}) {
        const end = Date.now() + timeout;
        for (;;) {
          const v = await page.eval(fn, ...args).catch(() => null);
          if (v) return v;
          if (Date.now() > end) throw new Error(`Timed out waiting for ${fn}`);
          await sleep(50);
        }
      },
      // Runs in the page before any of its own scripts, on every load.
      beforeLoad: (source) => s("Page.addScriptToEvaluateOnNewDocument", { source }),
      // Headless Chrome only delivers input to the tab in front.
      front: () => s("Page.bringToFront"),
      async key(key, { meta = false, shift = false } = {}) {
        await page.front();
        const modifiers = (meta ? (process.platform === "darwin" ? 4 : 2) : 0) | (shift ? 8 : 0);
        const code = key.length === 1 ? `Key${key.toUpperCase()}` : key;
        await s("Input.dispatchKeyEvent", { type: "keyDown", key, code, modifiers, windowsVirtualKeyCode: key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0 });
        await s("Input.dispatchKeyEvent", { type: "keyUp", key, code, modifiers });
      },
      async mouse(type, x, y, opts = {}) {
        if (type === "mousePressed" || type === "mouseMoved") await page.front();
        await s("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1, ...opts });
      },
      // modifiers: CDP's bit field (1 Alt, 2 Ctrl, 4 Meta, 8 Shift), held for the whole drag.
      async drag(from, to, steps = 8, modifiers = 0) {
        await page.mouse("mouseMoved", from.x, from.y, { buttons: 0, modifiers });
        await page.mouse("mousePressed", from.x, from.y, { modifiers });
        for (let i = 1; i <= steps; i++) await page.mouse("mouseMoved", from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps, { modifiers });
        await page.mouse("mouseReleased", to.x, to.y, { modifiers });
      },
      async screenshot(file) {
        const { data } = await s("Page.captureScreenshot", { format: "png" });
        if (file) await fs.writeFile(file, Buffer.from(data, "base64"));
        return data;
      },
      close: () => send("Target.closeTarget", { targetId }),
    };
    if (url) await page.goto(url);
    return page;
  }

  return {
    newPage,
    async close() {
      try { ws.close(); } catch {}
      proc.kill();
      await new Promise((r) => (proc.exitCode !== null ? r() : proc.on("exit", r)));
      rmSync(profile, { recursive: true, force: true });
    },
  };
}
