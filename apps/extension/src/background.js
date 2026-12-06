// relay's browser extension, background worker. Clicking the toolbar button (or
// ⌥⇧R) shows the relay toolbar on the page you're on; the toolbar (relay.js, built
// from client/relay.js in "extension" mode) asks this worker for everything that
// touches the network:
//   - the connection to a relay cloud project (a capture token, kept here in
//     chrome.storage, never in the site's own storage),
//   - relay cloud's capture API and the upload of each snapshot,
//   - fetching other sites' stylesheets, fonts and images the page itself may not
//     (needs the optional "all sites" permission, see welcome.html).
const CLOUD = "__CLOUD__";
const VERSION = chrome.runtime.getManifest().version; // relay cloud checks it (apps/web/lib/capture.ts)

// Incognito windows get their own connection and list of sites, kept in memory only
// (storage.session) and dropped when the last incognito window closes. Otherwise
// Chrome would share the normal window's connection with them, and you could snap
// in incognito without having signed in there.
const area = (inc) => (inc ? chrome.storage.session : chrome.storage.local);
const get = async (key, inc = false) => (await area(inc).get(key))[key];
const set = (key, value, inc = false) => area(inc).set({ [key]: value });
const del = (key, inc = false) => area(inc).remove(key);
const isIncognito = (sender) => !!sender?.tab?.incognito;
// { origin: { keepTyped } }. Version 0.1 kept a plain list of origins.
async function getSites(inc = false) {
  const s = await get("sites", inc);
  if (Array.isArray(s)) return Object.fromEntries(s.map((o) => [o, { keepTyped: false }]));
  return s && typeof s === "object" ? s : {};
}
const live = (c) => !!(c && c.token && c.project && Date.parse(c.expiresAt) > Date.now());

async function connection(inc = false) {
  const c = await get("connection", inc);
  if (c && !live(c)) await del("connection", inc);
  return live(c) ? c : null;
}
const revoke = (c) => fetch(`${CLOUD}/api/capture`, { method: "DELETE", headers: { authorization: `Bearer ${c.token}` } }).catch(() => {});

// ---------------------------------------------------------------- the toolbar

// Tabs with the toolbar open: { tabId: origin }. It comes back on each page you open
// on that site, until you close it (click the button again) or leave the site. Chrome
// keeps the access the click gave for as long as the tab stays on that site.
const openTabs = async () => (await chrome.storage.session.get("open")).open || {};
async function setOpen(tabId, origin) {
  const open = await openTabs();
  if (origin) open[tabId] = origin;
  else delete open[tabId];
  await chrome.storage.session.set({ open });
}

async function toggle(tab) {
  if (!tab?.id || !/^(https?|file):/.test(tab.url || "")) return; // not on chrome:// pages, the store, etc.
  // Local files need "Allow access to file URLs", which only you can turn on (on
  // relay's card in chrome://extensions). The welcome page says how.
  if (tab.url.startsWith("file:") && !(await chrome.extension.isAllowedFileSchemeAccess())) {
    await chrome.tabs.create({ url: chrome.runtime.getURL("welcome.html#files"), index: tab.index + 1, openerTabId: tab.id });
    return;
  }
  const target = { tabId: tab.id };
  // Already there: hide or show it again.
  const [{ result: found } = {}] = await chrome.scripting.executeScript({
    target,
    func: () => {
      const host = document.getElementById("__relay-toolbar");
      // One shown before the extension was reloaded or updated can't reach it any
      // more: it removes itself when asked, and a fresh one is put in its place.
      host?.dispatchEvent(new Event("relay:ping"));
      if (!host?.isConnected) return null;
      host.style.display = host.style.display === "none" ? "" : "none";
      return host.style.display === "none" ? "hidden" : "shown";
    },
  });
  if (!found) await chrome.scripting.executeScript({ target, files: ["relay.js"] });
  // As the page sees it: file:// pages say "file://" (new URL() would say "null").
  const origin = tab.url.startsWith("file:") ? "file://" : new URL(tab.url).origin;
  await setOpen(tab.id, found === "hidden" ? null : origin);
}

// A new page loaded in a tab that had the toolbar open: show it again if it's the same site.
chrome.tabs.onUpdated.addListener(async (tabId, info) => {
  if (info.status !== "complete") return;
  const origin = (await openTabs())[tabId];
  if (!origin) return;
  const target = { tabId };
  try {
    const [{ result } = {}] = await chrome.scripting.executeScript({
      target,
      func: () => ({ origin: location.origin, shown: !!document.getElementById("__relay-toolbar") }),
    });
    if (result.origin !== origin) return setOpen(tabId, null);
    if (!result.shown) await chrome.scripting.executeScript({ target, files: ["relay.js"] });
  } catch {
    await setOpen(tabId, null); // left the site: Chrome no longer lets it in
  }
});
chrome.tabs.onRemoved.addListener((tabId) => setOpen(tabId, null));
chrome.action.onClicked.addListener((tab) => toggle(tab).catch((e) => console.warn("[relay]", e)));
// Tests drive it without a click.
globalThis.relayToggle = toggle;

chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === "install") chrome.tabs.create({ url: chrome.runtime.getURL("welcome.html") });
});

// ---------------------------------------------------------------- connecting
// The Connect window on relay cloud sends the token straight here
// (externally_connectable); nothing else can.

let waiting = null; // { windowId, resolve, inc }

async function connect(project, inc = false) {
  if (waiting && waiting.inc !== inc) finish({ error: "Not connected" }); // the other kind of window asked
  if (waiting) {
    chrome.windows.update(waiting.windowId, { focused: true }).catch(() => {});
    return waiting.promise;
  }
  const q = new URLSearchParams({ origin: `chrome-extension://${chrome.runtime.id}` });
  if (project) q.set("project", project);
  // In incognito, the Connect window is incognito too: you sign in there.
  const win = await chrome.windows.create({ url: `${CLOUD}/capture/connect?${q}`, type: "popup", width: 460, height: 640, focused: true, incognito: inc });
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  waiting = { windowId: win.id, resolve, promise, inc };
  return promise;
}
const finish = (answer) => {
  const w = waiting;
  waiting = null;
  w?.resolve(answer);
};
chrome.windows.onRemoved.addListener(async (id) => {
  if (waiting?.windowId === id) finish({ error: "Not connected" });
  // The last incognito window closed: forget its connection, and revoke the token.
  const wins = await chrome.windows.getAll();
  if (wins.some((w) => w.incognito)) return;
  const c = await get("connection", true);
  if (c) revoke(c);
  await chrome.storage.session.remove(["connection", "sites"]);
});

// The Connect window closes itself once it's done, but Chrome won't let a page close
// its window after it has moved between pages (signing in on the way), so the
// extension, which opened it, closes it.
const closeConnectWindow = (sender) => {
  const id = sender.tab?.windowId;
  if (id != null && id === waiting?.windowId) chrome.windows.remove(id).catch(() => {});
};

chrome.runtime.onMessageExternal.addListener((msg, sender, reply) => {
  if (sender.origin !== CLOUD) return;
  if (msg?.type === "relay:connected" && live(msg.connection)) {
    const c = { token: msg.connection.token, expiresAt: msg.connection.expiresAt, project: { id: msg.connection.project.id, name: msg.connection.project.name } };
    // Kept for the kind of window it was made in (only an incognito Connect window can
    // connect incognito tabs).
    set("connection", c, isIncognito(sender)).then(() => {
      reply({ ok: true });
      closeConnectWindow(sender);
      finish({ connection: c });
    });
    return true;
  }
  if (msg?.type === "relay:cancelled") {
    reply({ ok: true });
    closeConnectWindow(sender);
    finish({ error: "Not connected" });
  }
});

// ---------------------------------------------------------------- relay cloud

async function api(path, { method = "GET", body } = {}, inc = false) {
  const c = await connection(inc);
  if (!c) return { ok: false, status: 401, body: { error: "Not connected" } };
  const res = await fetch(`${CLOUD}/api/capture${path}`, {
    method,
    headers: { authorization: `Bearer ${c.token}`, "x-relay-extension": VERSION, ...(body ? { "content-type": "application/json" } : {}) },
    body,
  });
  const out = await res.json().catch(() => ({}));
  if (res.status === 401) await del("connection", inc); // expired or revoked
  return { ok: res.ok, status: res.status, body: out };
}

const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");

// Hash, upload straight to storage (a signed URL), then add it to the project. The
// picture is taken in the cloud.
const MAX_HTML = 25 * 1024 * 1024; // relay cloud's limit per snapshot
const mb = (n) => `${(n / 1024 / 1024).toFixed(1)} MB`;

async function snap({ html, meta, label, page }, inc = false) {
  const bytes = new TextEncoder().encode(html);
  if (bytes.length > MAX_HTML) return { ok: false, error: `this page is too big to snap (${mb(bytes.length)}; the limit is ${mb(MAX_HTML)})` };
  const sha = hex(await crypto.subtle.digest("SHA-256", bytes));
  const prep = await api("/prepare", { method: "POST", body: JSON.stringify({ html_sha: sha }) }, inc);
  if (!prep.ok) return { ok: false, status: prep.status, error: prep.body.error };
  const up = prep.body.uploads?.html;
  if (up) {
    const res = await fetch(up.signedUrl, { method: "PUT", headers: { "content-type": "text/html; charset=utf-8" }, body: bytes });
    if (!res.ok) {
      const why = await res.json().catch(() => ({}));
      return { ok: false, status: res.status, error: `upload failed: ${why.message || res.status}` };
    }
  }
  const made = await api("/snapshots", { method: "POST", body: JSON.stringify({ meta, label, page, html_sha: sha }) }, inc);
  return made.ok ? { ok: true, body: made.body } : { ok: false, status: made.status, error: made.body.error };
}

// ---------------------------------------------------------------- other sites' files

const MAX_ASSET = 2 * 1024 * 1024;
const MAX_IMAGE = 12 * 1024 * 1024; // before shrinking
const RASTER = /^image\/(png|jpeg|webp|avif|bmp)$/;
const TYPES = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", bmp: "image/bmp",
  svg: "image/svg+xml", ico: "image/x-icon", woff2: "font/woff2", woff: "font/woff", ttf: "font/ttf", otf: "font/otf", css: "text/css",
};

// Big photos and screenshots are often full resolution, several MB each. Shrink them
// to at most 2400px wide as WebP (keeps transparency), if that's smaller.
async function shrink(blob) {
  if (!RASTER.test(blob.type) || blob.size < 200 * 1024) return blob;
  try {
    const bmp = await createImageBitmap(blob);
    const scale = Math.min(1, 2400 / bmp.width);
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(bmp.width * scale)), Math.max(1, Math.round(bmp.height * scale)));
    canvas.getContext("2d").drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close();
    const webp = await canvas.convertToBlob({ type: "image/webp", quality: 0.85 });
    return webp.size < blob.size ? webp : blob;
  } catch {
    return blob;
  }
}

async function fetchFile(url, as) {
  if (!/^(https?|file):/.test(url)) return null; // file: needs "Allow access to file URLs"
  // Chrome only lets this through for sites the extension may read (the "all sites"
  // option, or the tab you clicked it on); otherwise the site's CORS rules apply.
  const res = await fetch(url, { credentials: "omit" });
  if (!res.ok) return null;
  if (as === "text") return res.text();
  let blob = await res.blob();
  // Local files come without a type; images need one to show from a data: URL.
  if (!blob.type) blob = new Blob([blob], { type: TYPES[url.match(/\.(\w+)(?:[?#]|$)/)?.[1]?.toLowerCase()] || "" });
  if (RASTER.test(blob.type) && blob.size <= MAX_IMAGE) blob = await shrink(blob);
  if (blob.size > MAX_ASSET) return null;
  const b64 = btoa(Array.from(new Uint8Array(await blob.arrayBuffer()), (b) => String.fromCharCode(b)).join(""));
  return `data:${blob.type || "application/octet-stream"};base64,${b64}`;
}

// ---------------------------------------------------------------- messages from the toolbar

const handlers = {
  connection: (m, sender) => connection(isIncognito(sender)),
  disconnect: async (m, sender) => {
    const inc = isIncognito(sender);
    const c = await connection(inc);
    await del("connection", inc);
    if (c) await revoke(c);
    return { ok: true };
  },
  connect: (m, sender) => connect(m.project, isIncognito(sender)),
  api: (m, sender) => api(m.path, m, isIncognito(sender)),
  snap: (m, sender) => snap(m, isIncognito(sender)),
  // The toolbar's canvas button: switch to that canvas's tab if one is open (on any
  // page of the project), else open it next to the page you're on.
  "open-canvas": async (m, sender) => {
    const url = new URL(m.url);
    if (url.origin !== CLOUD) return { ok: false };
    const path = url.pathname.replace(/\/$/, "");
    // Only among tabs of the same kind (incognito or not) as the page you're on.
    const tab = (await chrome.tabs.query({ url: path ? `${CLOUD}${path}*` : `${CLOUD}/*` })).find((t) => t.incognito === isIncognito(sender));
    if (tab) {
      await chrome.tabs.update(tab.id, { active: true });
      await chrome.windows.update(tab.windowId, { focused: true });
      return { ok: true, reused: true };
    }
    await chrome.tabs.create({ url: url.href, ...(sender.tab ? { index: sender.tab.index + 1, openerTabId: sender.tab.id, windowId: sender.tab.windowId } : {}) });
    return { ok: true, reused: false };
  },
  fetch: async (m) => ({ data: await fetchFile(m.url, m.as).catch(() => null) }),
  // Sites you've agreed to snap into relay (asked once per site), and whether text
  // typed into their forms comes along (off unless you said so).
  site: async (m, sender) => {
    const inc = isIncognito(sender);
    const sites = await getSites(inc);
    if (m.allow) {
      sites[m.origin] = { keepTyped: !!m.keepTyped };
      await set("sites", sites, inc);
    }
    if (m.forget) {
      delete sites[m.origin];
      await set("sites", sites, inc);
    }
    const s = sites[m.origin];
    return { allowed: !!s, keepTyped: !!s?.keepTyped };
  },
  sites: () => getSites(),
};

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  // Only the toolbar (a content script of this extension) and its own pages.
  if (sender.id !== chrome.runtime.id || !handlers[msg?.type]) return;
  Promise.resolve(handlers[msg.type](msg, sender))
    .then(reply)
    .catch((e) => reply({ ok: false, error: e.message || String(e) }));
  return true; // answering later
});
