// What the toolbar's capture (client/relay.js) keeps from a page's form fields.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { launchChrome, chromePath, REPO, startRelay } from "./helpers.js";

test("capture keeps typed field values but never a password, even one written in the HTML", { skip: !chromePath && "no Chrome installed" }, async () => {
  const server = http.createServer((_req, res) => {
    res.setHeader("content-type", "text/html");
    res.end(`<!doctype html><html><body><form>
      <input name="email" value="from-html@example.com">
      <input type="password" name="pw" value="hunter2-in-html">
      <textarea name="note"></textarea>
    </form></body></html>`);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const chrome = await launchChrome();
  try {
    const page = await chrome.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.eval(() => {
      document.querySelector("[name=email]").value = "typed@example.com";
      document.querySelector("[name=pw]").value = "typed-secret";
      document.querySelector("textarea").value = "a note";
    });
    await page.eval(new Function("src", "eval(src)"), await fs.readFile(path.join(REPO, "client/relay.js"), "utf8"));
    const html = await page.eval(() => window.relay.capture());
    assert.match(html, /value="typed@example\.com"/);
    assert.match(html, /<textarea name="note">a note<\/textarea>/);
    assert.doesNotMatch(html, /hunter2|typed-secret/);
    assert.match(html, /<input type="password" name="pw">/);
  } finally {
    await chrome.close();
    server.close();
  }
});

test("capture keeps only the fonts the page loaded, each in its best format", { skip: !chromePath && "no Chrome installed" }, async () => {
  const font = await fs.readFile(path.join(REPO, "apps/web/fonts/Inter.ttf"));
  const server = http.createServer((req, res) => {
    if (req.url.startsWith("/inter.ttf")) {
      res.setHeader("content-type", "font/ttf");
      return res.end(font);
    }
    res.setHeader("content-type", "text/html");
    res.end(`<!doctype html><html><head><style>
      @font-face { font-family: "Used"; src: url(/inter.eot?#iefix) format("embedded-opentype"), url(/inter.ttf) format("truetype"); }
      @font-face { font-family: "Used"; font-weight: 700; src: url(/inter.ttf?bold) format("truetype"); }
      @font-face { font-family: "Unused"; src: url(/inter.ttf?unused) format("truetype"); }
      body { font-family: "Used"; }
    </style></head><body><p>Hello</p></body></html>`);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const chrome = await launchChrome();
  try {
    const page = await chrome.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.waitFor(() => document.fonts.status === "loaded" && [...document.fonts].some((f) => f.status === "loaded"));
    await page.eval(new Function("src", "eval(src)"), await fs.readFile(path.join(REPO, "client/relay.js"), "utf8"));
    const html = await page.eval(() => window.relay.capture());
    const faces = html.match(/@font-face\s*\{[^}]*\}/g) || [];
    assert.equal(faces.length, 1, faces.join("\n")); // the bold and "Unused" faces never loaded
    assert.match(faces[0], /font-family: "Used"/);
    assert.match(faces[0], /src: url\("data:font\/ttf;base64,/); // inlined, the eot dropped
    assert.doesNotMatch(faces[0], /eot|embedded-opentype/);
  } finally {
    await chrome.close();
    server.close();
  }
});

test("cloud toolbar: before connecting, a Connect button stands in for the page picker and Snap, and opens Connect once", { skip: !chromePath && "no Chrome installed" }, async () => {
  const server = http.createServer((_req, res) => {
    res.setHeader("content-type", "text/html");
    res.end("<!doctype html><html><body><h1>Site</h1></body></html>");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const chrome = await launchChrome();
  try {
    const page = await chrome.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    const src = (await fs.readFile(path.join(REPO, "client/relay.js"), "utf8")).replace('const MODE = "local";', 'const MODE = "cloud";');
    await page.eval(() => {
      window.__opened = [];
      window.open = (url) => (window.__opened.push(url), null); // as if pop-ups were blocked
    });
    await page.eval(new Function("src", "eval(src)"), src);
    await page.waitFor(() => document.querySelector("#__relay-toolbar")?.shadowRoot.querySelector(".connect:not([hidden])"));
    const shown = await page.eval(() => {
      const s = document.querySelector("#__relay-toolbar").shadowRoot;
      return { connect: s.querySelector(".connect").textContent, page: !s.querySelector(".page").hidden, snap: !s.querySelector(".snap").hidden };
    });
    assert.deepEqual(shown, { connect: "Connect to relay", page: false, snap: false });
    await page.eval(() => document.querySelector("#__relay-toolbar").shadowRoot.querySelector(".connect").click());
    await new Promise((r) => setTimeout(r, 200));
    assert.deepEqual(page.errors.filter((e) => /Maximum call stack/.test(e)), []);
    const opened = await page.eval(() => window.__opened);
    assert.equal(opened.length, 1);
    assert.match(opened[0], /\/capture\/connect\?origin=http%3A%2F%2F127\.0\.0\.1/);
  } finally {
    await chrome.close();
    server.close();
  }
});

test("extension toolbar left behind by an extension reload says so, and steps aside for a fresh one", { skip: !chromePath && "no Chrome installed" }, async () => {
  const server = http.createServer((_req, res) => {
    res.setHeader("content-type", "text/html");
    res.end("<!doctype html><html><body><h1>Site</h1></body></html>");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const chrome = await launchChrome();
  try {
    const page = await chrome.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    // What an orphaned content script sees: chrome.runtime without an id, and every message failing.
    await page.eval(() => {
      window.chrome = { runtime: { sendMessage: () => Promise.reject(new Error("Extension context invalidated.")) } };
    });
    const src = (await fs.readFile(path.join(REPO, "client/relay.js"), "utf8")).replace('const MODE = "local";', 'const MODE = "extension";').replaceAll('"__RELAY_CLOUD__"', '"https://relay.example"');
    await page.eval(new Function("src", "eval(src)"), src);
    await page.waitFor(() => document.querySelector("#__relay-toolbar")?.shadowRoot.querySelector(".snap"));
    await page.eval(() => document.querySelector("#__relay-toolbar").shadowRoot.querySelector(".snap").click());
    await page.waitFor(() => /Reload this page/.test(document.querySelector("#__relay-toolbar").shadowRoot.querySelector(".toast")?.textContent || ""));
    // The extension's toggle pings it before showing it again: it removes itself.
    const left = await page.eval(() => {
      const host = document.querySelector("#__relay-toolbar");
      host.dispatchEvent(new Event("relay:ping"));
      return !!document.querySelector("#__relay-toolbar");
    });
    assert.equal(left, false);
  } finally {
    await chrome.close();
    server.close();
  }
});

// The extension mode toolbar, with a stand-in for its background worker.
async function extensionPage(chrome, server, worker) {
  const page = await chrome.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.eval(new Function("worker", "window.__sent = []; window.chrome = { runtime: { id: 'test', sendMessage: async (m) => { window.__sent.push(m); return (" + worker + ")(m); } } };"), "");
  const src = (await fs.readFile(path.join(REPO, "client/relay.js"), "utf8")).replace('const MODE = "local";', 'const MODE = "extension";').replaceAll('"__RELAY_CLOUD__"', '"https://relay.example"');
  await page.eval(new Function("src", "eval(src)"), src);
  await page.waitFor(() => document.querySelector("#__relay-toolbar")?.shadowRoot.querySelector(".snap"));
  return page;
}

test("extension: typed text is kept unless turned off for the site; hidden fields and passwords never are", { skip: !chromePath && "no Chrome installed" }, async () => {
  const server = http.createServer((_req, res) => {
    res.setHeader("content-type", "text/html");
    res.end(`<!doctype html><html><body><form>
      <input name="email" placeholder="Email">
      <input type="hidden" name="csrf" value="secret-token">
      <input type="submit" value="Sign up">
      <input type="checkbox" name="agree">
      <textarea name="note"></textarea>
    </form></body></html>`);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const chrome = await launchChrome();
  try {
    // This site has typed text turned off.
    const worker = `(m) => {
      if (m.type === "connection") return { token: "rct_x", expiresAt: new Date(Date.now() + 864e5).toISOString(), project: { id: "p", name: "Checkout" } };
      if (m.type === "site") return { allowed: true, keepTyped: false };
      if (m.type === "api") return { ok: true, status: 200, body: { project: { id: "p", name: "Checkout" }, pages: [{ id: "p1", name: "Page 1" }] } };
      if (m.type === "snap") return { ok: true, body: {} };
      return null;
    }`;
    const page = await extensionPage(chrome, server, worker);
    await page.eval(() => {
      document.querySelector("[name=email]").value = "typed@example.com";
      document.querySelector("textarea").value = "a private note";
      document.querySelector("[name=agree]").checked = true;
    });
    const kept = await page.eval(() => window.relay.capture());
    assert.match(kept, /value="typed@example\.com"/); // on by default
    assert.match(kept, /a private note/);
    assert.doesNotMatch(kept, /secret-token/);
    await page.waitFor(() => document.querySelector("#__relay-toolbar").shadowRoot.querySelector(".proj").dataset.tip.includes("Checkout"));
    await page.eval(() => document.querySelector("#__relay-toolbar").shadowRoot.querySelector(".snap").click());
    await page.waitFor(() => window.__sent.some((m) => m.type === "snap"));
    const html = (await page.eval(() => window.__sent)).find((m) => m.type === "snap").html;
    assert.doesNotMatch(html, /typed@example\.com|a private note|secret-token/);
    assert.match(html, /placeholder="Email"/);
    assert.match(html, /value="Sign up"/); // a button's label stays
    assert.match(html, /name="agree" checked/); // choices stay
  } finally {
    await chrome.close();
    server.close();
  }
});

test("extension: the first snap on a site asks in the toolbar, keeps typed text, and remembers the answer", { skip: !chromePath && "no Chrome installed" }, async () => {
  const server = http.createServer((_req, res) => {
    res.setHeader("content-type", "text/html");
    res.end(`<!doctype html><html><body><input name="q"></body></html>`);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const chrome = await launchChrome();
  const worker = `(m) => {
    if (m.type === "connection") return { token: "rct_x", expiresAt: new Date(Date.now() + 864e5).toISOString(), project: { id: "p", name: "Checkout" } };
    if (m.type === "site") return m.allow ? { allowed: true, keepTyped: m.keepTyped } : { allowed: false };
    if (m.type === "api") return { ok: true, status: 200, body: { project: { id: "p", name: "Checkout" }, pages: [{ id: "p1", name: "Page 1" }] } };
    if (m.type === "snap") return { ok: true, body: {} };
    return null;
  }`;
  try {
    const page = await extensionPage(chrome, server, worker);
    await page.eval(() => (document.querySelector("[name=q]").value = "typed"));
    const sr = () => document.querySelector("#__relay-toolbar").shadowRoot;
    await page.waitFor(() => document.querySelector("#__relay-toolbar").shadowRoot.querySelector(".proj").dataset.tip.includes("Checkout"));
    await page.eval(() => document.querySelector("#__relay-toolbar").shadowRoot.querySelector(".snap").click());
    await page.waitFor(() => !document.querySelector("#__relay-toolbar").shadowRoot.querySelector(".ask").hidden);
    assert.match(await page.eval(() => document.querySelector("#__relay-toolbar").shadowRoot.querySelector("#relay-ask-title").textContent), /into “Checkout”/);
    await page.eval(() => {
      const s = document.querySelector("#__relay-toolbar").shadowRoot;
      s.querySelector(".ask .ok").click();
    });
    await page.waitFor(() => window.__sent.some((m) => m.type === "snap"));
    const sent = await page.eval(() => window.__sent);
    assert.ok(sent.some((m) => m.type === "site" && m.allow && m.keepTyped === true));
    assert.match(sent.find((m) => m.type === "snap").html, /value="typed"/);
    void sr;
  } finally {
    await chrome.close();
    server.close();
  }
});

test("a snap keeps the page as it was at the click, and you can snap again while earlier ones upload", { skip: !chromePath && "no Chrome installed" }, async () => {
  const relay = await startRelay();
  // A slow image keeps each snap busy (inlining it) well after the click.
  const server = http.createServer((req, res) => {
    if (req.url.startsWith("/slow.svg"))
      return setTimeout(() => res.writeHead(200, { "content-type": "image/svg+xml" }).end('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>'), 600);
    res.setHeader("content-type", "text/html");
    res.end(`<!doctype html><html><head><style>h1 { color: rgb(1, 2, 3); }</style></head>
      <body><h1 id="t">first</h1><img src="/slow.svg"><script src="${relay.base}/relay.js"></script></body></html>`);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const chrome = await launchChrome();
  try {
    const page = await chrome.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.waitFor(() => window.relay);
    // Three snaps in a row, changing the page (its text and its styles) straight after each.
    const pending = await page.eval(() => {
      const t = document.getElementById("t");
      const sheet = document.styleSheets[0];
      window.relay.snap();
      t.textContent = "second";
      sheet.insertRule("h1 { color: rgb(4, 5, 6); }", sheet.cssRules.length);
      window.relay.snap();
      t.textContent = "third";
      window.relay.snap();
      t.textContent = "changed after the last snap";
      return document.getElementById("__relay-toolbar").shadowRoot.querySelector(".pending").textContent;
    });
    assert.equal(pending, "3"); // all three waiting, none lost to the first still running
    await page.waitFor(() => document.getElementById("__relay-toolbar").shadowRoot.querySelector(".pending").hidden, { timeout: 20000 });
    const snaps = (await relay.api("GET", "/api/snapshots")).json;
    assert.equal(snaps.length, 3);
    const html = await Promise.all(snaps.map((m) => fs.readFile(path.join(relay.dir, "snaps", `${m.id}.html`), "utf8")));
    const text = html.map((h) => h.match(/<h1 id="t">([^<]*)<\/h1>/)[1]).sort();
    assert.deepEqual(text, ["first", "second", "third"]);
    const first = html.find((h) => h.includes(">first<"));
    assert.doesNotMatch(first, /rgb\(4, 5, 6\)/); // the rule added after the first click isn't in it
    assert.match(html.find((h) => h.includes(">second<")), /rgb\(4, 5, 6\)/);
    for (const h of html) assert.match(h, /src="data:image\/svg\+xml/); // and the slow image did get inlined
  } finally {
    await chrome.close();
    server.close();
    await relay.stop();
  }
});
