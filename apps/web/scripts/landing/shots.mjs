// Retakes the landing page's pictures (public/landing/*.webp) from the real canvas, agent
// window and toolbar. The example app is FreshCut (https://freshcut-cyan.vercel.app), snapped
// with relay's own toolbar; the people and their comments are made up. Needs Chrome:
//   node apps/web/scripts/landing/shots.mjs
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { startRelay, launchChrome } from "../../../../tests/helpers.js";

const APP = "https://freshcut-cyan.vercel.app";
const D = { w: 1280, h: 800 }, T = { w: 768, h: 1024 }, P = { w: 390, h: 760 };
const pages = [
  { id: "home", url: "/", label: "Home", size: D, x: 0, y: 0 },
  { id: "tablet", url: "/", label: "Tablet", size: T, x: 1400, y: 0 },
  { id: "phone", url: "/", label: "Phone", size: P, x: 2288, y: 0 },
  { id: "signup", url: "/signup.html", label: "Sign up", size: D, x: 2798, y: 0 },
  { id: "login", url: "/login.html", label: "Log in", size: D, x: 2798, y: 1000 },
  { id: "fixed", url: "/", label: "Home 2", size: D, x: 1400, y: 0, fixed: true }, // once Ana's comment has been dealt with
];
// What people talk about: [page, the element's tag, its text].
const want = { demo: ["home", "a", "Watch a demo"], copies: ["home", "h2", "One retake, every copy replaced"], updates: ["signup", "label", "Send me product updates"] };

const out = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../public/landing");
await fs.mkdir(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const r = await startRelay();
const chrome = await launchChrome();
// The app with relay's toolbar added, as its own developer would see it.
const site = http.createServer(async (req, res) => {
  const up = await fetch(APP + req.url);
  const type = up.headers.get("content-type") || "";
  let body = Buffer.from(await up.arrayBuffer());
  if (type.includes("html") && !req.url.includes("product-demo")) body = body.toString().replace("</body>", `<script src="${r.base}/relay.js"></script></body>`);
  res.writeHead(up.status, { "Content-Type": type }).end(body);
});
await new Promise((ok) => site.listen(0, "127.0.0.1", ok));
const local = `http://127.0.0.1:${site.address().port}`;
const size = (tab, width, height) => tab.cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: false });
const shot = async (tab, clip) => Buffer.from((await tab.cdp.send("Page.captureScreenshot", { format: "png", ...(clip ? { clip: { ...clip, scale: 1 } } : {}) })).data, "base64");
const save = async (name, png, width) => {
  const i = await sharp(png).resize({ width, withoutEnlargement: true }).webp({ quality: 88 }).toFile(path.join(out, `${name}.webp`));
  console.log(name, `${i.width}x${i.height}`, `${Math.round(i.size / 1024)} KB`);
};

try {
  await r.api("PUT", "/api/canvas", { version: 2, activePage: "p1", deletedPages: [], pages: [{ id: "p1", name: "Website", camera: null, layout: {}, annotations: [] }] });
  const at = {};
  for (const p of pages) {
    const tab = await chrome.newPage();
    await size(tab, p.size.w, p.size.h);
    await tab.cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await tab.goto(local + p.url);
    await sleep(1500);
    // Down the page and back, so everything that waits to be seen has arrived.
    await tab.eval(async () => {
      for (let y = 0; y < document.documentElement.scrollHeight; y += 500) { scrollTo({ top: y, behavior: "instant" }); await new Promise((r) => setTimeout(r, 250)); }
      scrollTo({ top: 0, behavior: "instant" });
    });
    await sleep(1500);
    await tab.eval((fixed) => {
      if (fixed) for (const a of document.querySelectorAll("a")) if (a.textContent.trim() === "Watch a demo") a.lastChild.textContent = "Watch a 2-minute demo";
      window.bar = [...document.querySelectorAll("*")].find((el) => el.shadowRoot?.querySelector(".snap"));
    }, !!p.fixed);
    if (p.id === "home") await save("toolbar", await shot(tab), 2560);
    const had = new Set((await r.api("GET", "/api/snapshots")).json.map((m) => m.id));
    await tab.eval(() => void window.bar.shadowRoot.querySelector(".snap").click());
    for (let i = 0; !p.snap; i++) {
      if (i > 60) throw new Error(`no snapshot of ${p.id}`);
      await sleep(250);
      p.snap = (await r.api("GET", "/api/snapshots")).json.find((m) => !had.has(m.id))?.id;
    }
    p.html = await fs.readFile(path.join(r.dir, "snaps", `${p.snap}.html`), "utf8");
    await tab.eval(() => window.bar.remove());
    p.h = Math.max(p.size.h, await tab.eval(() => document.documentElement.scrollHeight)); // a frame is as long as its page
    p.picture = "data:image/png;base64," + Buffer.from((await tab.cdp.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: 0, y: 0, width: p.size.w, height: p.h, scale: 1 } })).data, "base64").toString("base64");
    // Where the elements are, in the snapshot itself.
    await tab.goto(`${r.base}/snaps/${p.snap}.html`);
    await sleep(800);
    for (const [k, [id, tag, text]] of Object.entries(want)) {
      if (id !== p.id) continue;
      at[k] = { snap: id, ...(await tab.eval((tag, text) => {
        const el = [...document.querySelectorAll(tag)].find((e) => e.textContent.trim() === text && e.getBoundingClientRect().width);
        if (!el) return null;
        const b = el.getBoundingClientRect(), path = [];
        for (let e = el; e.parentElement; e = e.parentElement) path.unshift([...e.parentElement.children].indexOf(e));
        return { path: [path], dx: Math.min(b.width * 0.9, 190), dy: 6, rel: { x: b.x + Math.min(b.width * 0.9, 190), y: b.y + 6 }, label: el.localName + [...el.classList].map((c) => "." + c).join("") };
      }, tag, text)) };
      if (!at[k].path) throw new Error(`“${text}” isn't on ${id} any more`);
    }
    await tab.close();
  }

  const when = (min) => new Date(Date.now() - min * 60000).toISOString();
  const said = [
    ["demo", "ana", "The link further down says it’s 2 minutes. Say that here too.", 14], ["demo", "you", "Good call. “Watch a 2-minute demo”?", 6],
    ["copies", "sam", "Can this one show Slack?", 48], ["updates", "sam", "Should this start unticked?", 60],
  ];
  const fileOf = (ids) => {
    const on = pages.filter((p) => ids.includes(p.id));
    const talk = said.filter(([k]) => ids.includes(want[k][0]));
    return {
      metas: on.map((p) => ({ id: p.id, url: APP + p.url, title: p.label, label: p.label, viewport: p.size, docHeight: p.h, preview: { v: 1, w: p.size.w, h: p.h, r: 2 }, createdAt: when(p.fixed ? 2 : 200) })),
      html: Object.fromEntries(on.map((p) => [p.id, p.html])),
      picture: Object.fromEntries(on.map((p) => [p.id, p.picture])),
      people: { you: { name: "Kit", color: "#0f5c4a" }, ana: { name: "Ana", color: "#d6246e" }, sam: { name: "Sam", color: "#a14a06" } },
      state: {
        version: 3, project: {}, snapshots: {}, annotations: {},
        pages: { pm: { id: "pm", name: "Website", sortKey: "V" }, pn: { id: "pn", name: "Dashboard", sortKey: "W" } },
        placements: Object.fromEntries(on.map((p) => [p.id, { id: p.id, pageId: "pm", x: p.x, y: p.y }])),
        threads: Object.fromEntries([...new Set(talk.map(([k]) => k))].map((k) => {
          const [, author, , m] = talk.find((c) => c[0] === k);
          return [k, { id: k, pageId: "pm", at: at[k], author, createdAt: when(m) }];
        })),
        comments: Object.fromEntries(talk.map(([threadId, author, text, m], i) => [`c${i}`, { id: `c${i}`, threadId, text, author, createdAt: when(m) }])),
      },
    };
  };
  const store = (file, camera) => `(() => {
    const f = ${JSON.stringify(file)}, urls = {}, id = (x) => x?.id ?? x;
    const listeners = [];
    localStorage.setItem("relay:theme", "light");
    window.RELAY_STORE = {
      kind: "memory", people: async () => ({ me: "you", people: f.people }), share: () => {},
      here: (me, cb) => cb([{ id: "ana" }, { id: "sam" }]),
      state: async () => ({ state: structuredClone(f.state), prefs: { activePage: "pm", cameras: { pm: ${JSON.stringify(camera)} } }, seq: 0 }),
      snapshots: async () => f.metas, submit: async (c, ops) => ({ accepted: ops.map((op, i) => ({ seq: i + 1, op })), rejected: [] }),
      since: async () => [], savePrefs: async () => {}, subscribe: (h) => (listeners.push(h), () => {}),
      trash: async () => {}, restore: async () => null, duplicate: async () => null, rename: async () => null,
      info: async () => ({ name: "FreshCut" }), toolbarSnippet: () => "",
      snapshotUrl: (x) => (urls[id(x)] ??= URL.createObjectURL(new Blob([f.html[id(x)]], { type: "text/html" }))),
      pictureUrl: (x) => f.picture[id(x)],
    };
  })();`;
  const canvas = async (w, h, camera, ids) => {
    const tab = await chrome.newPage();
    await size(tab, w, h);
    await tab.beforeLoad(store(fileOf(ids), camera));
    await tab.goto(r.base + "/");
    await tab.waitFor(() => document.querySelectorAll("#pins .cpin").length > 0, { timeout: 15000 });
    // Zoomed out, a phone frame is too narrow for its address as well as its name.
    await tab.eval(() => document.head.insertAdjacentHTML("beforeend", `<style>.card:is([data-id="phone"], [data-id="tablet"]) header > :not(.label) { display: none !important }</style>`));
    await sleep(1500);
    return tab;
  };
  const openThread = async (tab) => {
    await tab.eval(() => { location.hash = "comment=demo"; });
    await tab.waitFor(() => document.querySelector("#thread-ink rect") && document.querySelector("#thread .thread-on"), { timeout: 15000 });
    await tab.eval(() => document.activeElement?.blur());
    await sleep(1200);
  };

  const all = pages.filter((p) => !p.fixed).map((p) => p.id);
  // The whole board.
  await save("board", await shot(await canvas(1280, 800, { x: 262, y: 76, z: 0.243 }, all)), 2560);
  // Both versions.
  await save("versions", await shot(await canvas(1280, 460, { x: 264, y: 70, z: 0.37 }, ["home", "fixed"])), 2560);
  // Close up, with a comment open on one button.
  const hero = await canvas(1280, 800, { x: 262, y: 64, z: 1 }, all);
  await openThread(hero);
  await save("comment", await shot(hero), 2560);
  // What an agent gets.
  await hero.eval(() => {
    document.querySelector('#thread [title="More options"]').click();
    [...document.querySelectorAll(".thread-menu button")].find((b) => b.textContent.startsWith("Copy for AI agent")).click();
  });
  await hero.waitFor(() => document.querySelector(".agent-shot img") && document.querySelector(".agent-prompt").textContent, { timeout: 15000 });
  await sleep(600);
  const box = await hero.eval(() => { const b = document.querySelector(".agent").getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height }; });
  await save("agent", await shot(hero, box), 1120);
} finally {
  await chrome.close();
  site.close();
  await r.stop();
}
