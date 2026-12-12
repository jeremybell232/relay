// Retakes the landing page's pictures (public/landing/*.webp) from the real canvas, agent
// window and toolbar, with a made-up file and people, and writes the live frames at its top
// (public/landing/frames/*.html; their font, inter.woff2, is Google Fonts' latin Inter). Needs Chrome:
//   node apps/web/scripts/landing/shots.mjs
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { startRelay, launchChrome } from "../../../../tests/helpers.js";
import { fixed, pages } from "./sample.mjs";

const out = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../public/landing");
await fs.mkdir(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const r = await startRelay();
const chrome = await launchChrome();
const size = (tab, width, height) => tab.cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: false });
const shot = async (tab, clip) => Buffer.from((await tab.cdp.send("Page.captureScreenshot", { format: "png", ...(clip ? { clip: { ...clip, scale: 1 } } : {}) })).data, "base64");
const save = async (name, png, width) => {
  const i = await sharp(png).resize({ width, withoutEnlargement: true }).webp({ quality: 88 }).toFile(path.join(out, `${name}.webp`));
  console.log(name, `${i.width}x${i.height}`, `${Math.round(i.size / 1024)} KB`);
};
const SELF_INTER = `@font-face{font-family:Inter;src:url(inter.woff2) format("woff2");font-weight:100 900;font-display:swap}`;
const INTER = `<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400..700&display=swap">`;

try {
  // Each page's picture, and where the elements people talk about are.
  const pin = (sel) => `(() => { const el = document.querySelector(${JSON.stringify(sel)}); const b = el.getBoundingClientRect(); const path = []; for (let e = el; e.parentElement; e = e.parentElement) path.unshift([...e.parentElement.children].indexOf(e)); return { path: [path], dx: b.width * 0.8, dy: 6, rel: { x: b.x + b.width * 0.8, y: b.y + 6 }, label: el.localName + [...el.classList].map((c) => "." + c).join("") }; })()`;
  const want = { cheap: ["sailings", ".sail:nth-of-type(2) .book"], low: ["sailings", ".tag.low"], pay: ["checkout", ".pay"], calm: ["empty", ".empty"] };
  const at = {};
  await fs.mkdir(path.join(out, "frames"), { recursive: true });
  for (const p of pages) await fs.writeFile(path.join(out, "frames", `${p.id}.html`), p.html.replace("<style>", `<style>${SELF_INTER}html{overflow:hidden}`));
  for (const [name, html] of [["before", pages[0].html], ["after", fixed]]) {
    const tab = await chrome.newPage();
    await size(tab, 1280, 800);
    await tab.goto("data:text/html;charset=utf-8," + encodeURIComponent(html.replace("<style>", `${INTER}<style>`)));
    await tab.eval(() => document.fonts.ready.then(() => true));
    await save(name, await shot(tab), 1800);
    await tab.close();
  }
  for (const p of pages) {
    const tab = await chrome.newPage();
    await size(tab, p.size.w, p.size.h);
    p.html = p.html.replace("<style>", `${INTER}<style>`);
    await tab.goto("data:text/html;charset=utf-8," + encodeURIComponent(p.html));
    await tab.eval(() => document.fonts.ready.then(() => true));
    p.picture = "data:image/png;base64," + (await shot(tab)).toString("base64");
    for (const [k, [id, sel]] of Object.entries(want)) if (id === p.id) at[k] = { snap: id, ...(await tab.eval(new Function(`return ${pin(sel)}`))) };
    await tab.close();
  }

  const when = (min) => new Date(Date.now() - min * 60000).toISOString();
  const file = {
    metas: pages.map((p) => ({ id: p.id, url: `https://tideline.example/${p.id}`, title: p.label, label: p.label, viewport: p.size, docHeight: p.size.h, preview: { v: 1, ...p.size, r: 2 }, createdAt: when(200) })),
    html: Object.fromEntries(pages.map((p) => [p.id, p.html])),
    picture: Object.fromEntries(pages.map((p) => [p.id, p.picture])),
    people: { you: { name: "Kit", color: "#0f5c4a" }, ana: { name: "Ana", color: "#d6246e" }, sam: { name: "Sam", color: "#a14a06" } },
    state: {
      version: 3, project: {}, snapshots: {}, annotations: {},
      pages: { pm: { id: "pm", name: "Booking", sortKey: "V" }, pn: { id: "pn", name: "Account", sortKey: "W" } },
      placements: Object.fromEntries(pages.map((p) => [p.id, { id: p.id, pageId: "pm", x: p.x, y: p.y }])),
      threads: Object.fromEntries([["cheap", "ana", 14], ["pay", "sam", 48], ["calm", "ana", 60]].map(([id, author, m]) => [id, { id, pageId: "pm", at: at[id], author, createdAt: when(m) }])),
      comments: Object.fromEntries([
        ["cheap", "ana", "Make this one stand out. It's the cheapest sailing of the day.", 14], ["cheap", "you", "Agreed, filled for this one and quiet for the rest", 6],
        ["pay", "sam", "Say what happens next", 48], ["calm", "ana", "Love this", 60],
      ].map(([threadId, author, text, m], i) => [`c${i}`, { id: `c${i}`, threadId, text, author, createdAt: when(m) }])),
    },
  };
  const store = (camera) => `(() => {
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
      info: async () => ({ name: "Tideline" }), toolbarSnippet: () => "",
      snapshotUrl: (x) => (urls[id(x)] ??= URL.createObjectURL(new Blob([f.html[id(x)]], { type: "text/html" }))),
      pictureUrl: (x) => f.picture[id(x)],
    };
  })();`;
  const canvas = async (w, h, camera) => {
    const tab = await chrome.newPage();
    await size(tab, w, h);
    await tab.beforeLoad(store(camera));
    await tab.goto(r.base + "/");
    await tab.waitFor(() => document.querySelectorAll("#pins .cpin").length === 3, { timeout: 15000 });
    // Zoomed out, a phone frame is too narrow for its address as well as its name.
    await tab.eval(() => document.head.insertAdjacentHTML("beforeend", `<style>.card:is([data-id="phone-list"], [data-id="ticket"]) header > :not(.label) { display: none !important }</style>`));
    await sleep(1500);
    return tab;
  };
  const openThread = async (tab) => {
    await tab.eval(() => { location.hash = "comment=cheap"; });
    await tab.waitFor(() => document.querySelector("#thread-ink rect") && document.querySelector("#thread .thread-on"), { timeout: 15000 });
    await tab.eval(() => document.activeElement?.blur());
    await sleep(1200);
  };

  // Close up, with a comment open on one button.
  const hero = await canvas(1280, 800, { x: 280, y: 90, z: 0.46 });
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

  // The toolbar, on the page itself.
  await r.api("PUT", "/api/canvas", { version: 2, activePage: "p1", deletedPages: [], pages: [{ id: "p1", name: "Booking", camera: null, layout: {}, annotations: [] }] });
  const bar = await chrome.newPage();
  await size(bar, 1280, 800);
  await bar.goto(r.base + "/canvas.css"); // any page of relay's, to be on its origin
  await bar.eval((html, src) => { document.open(); document.write(html.replace("</body>", `<script src="${src}"></scr` + `ipt></body>`)); document.close(); }, pages[0].html, r.base + "/relay.js");
  await sleep(2500);
  await save("toolbar", await shot(bar), 2560);
} finally {
  await chrome.close();
  await r.stop();
}
