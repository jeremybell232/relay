// Copies relay's canvas (canvas/) and data model (packages/core) into public/, where
// the web app serves them at the same paths the local relay server does.
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repo = path.resolve(web, "../..");
const out = path.join(web, "public");
await fs.mkdir(path.join(out, "core"), { recursive: true });
for (const f of ["canvas.js", "canvas.css", "camera.js"]) await fs.copyFile(path.join(repo, "canvas", f), path.join(out, f));
for (const f of await fs.readdir(path.join(repo, "packages/core/src"))) await fs.copyFile(path.join(repo, "packages/core/src", f), path.join(out, "core", f));
// The toolbar, for websites to load from the cloud: switched to cloud mode, where it
// snaps straight into a project with a capture token instead of to a local relay.
const toolbar = await fs.readFile(path.join(repo, "client/relay.js"), "utf8");
const MODE = 'const MODE = "local";';
if (!toolbar.includes(MODE)) throw new Error(`client/relay.js has no ${MODE} line`);
await fs.writeFile(path.join(out, "relay.js"), toolbar.replace(MODE, 'const MODE = "cloud";'));
// The canvas page's markup, for the project page to render.
await fs.mkdir(path.join(web, "generated"), { recursive: true });
const html = await fs.readFile(path.join(repo, "canvas/index.html"), "utf8");
const body = html.slice(html.indexOf("<body>") + 6, html.lastIndexOf("</body>")).replace(/<script[^>]*src="\/canvas\.js"[^>]*><\/script>/, "");
await fs.writeFile(path.join(web, "generated/canvas-body.html"), body.trim() + "\n");
console.log("synced canvas into public/");
