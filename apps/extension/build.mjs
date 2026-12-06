// Builds the extension into dist/ (load it from chrome://extensions → Load unpacked):
//   node apps/extension/build.mjs                         → relay cloud (relayhandoff.design)
//   node apps/extension/build.mjs --cloud http://localhost:3100 --out dist-dev
//   node apps/extension/build.mjs --store                 → dist-store/ and relay-<version>.zip
//     for the Chrome Web Store: without the development key (the store gives the
//     extension its own ID and refuses a manifest that has one). See store/listing.md.
// The toolbar is client/relay.js switched to "extension" mode. A local cloud also gets
// permission for localhost pages, so tests can show the toolbar without a click.
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../..");
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const cloud = new URL(arg("cloud", "https://relayhandoff.design")).origin;
const store = process.argv.includes("--store");
const out = path.resolve(here, arg("out", store ? "dist-store" : "dist"));
// Where snapshots are uploaded to (signed upload URLs for relay's Supabase storage).
const storage = new URL(arg("storage", "https://ykfghfbdmywyscxwjnji.supabase.co")).origin;
// Match patterns don't take ports.
const pattern = (origin) => {
  const u = new URL(origin);
  return `${u.protocol}//${u.hostname}/*`;
};
const local = /^(localhost|127\.0\.0\.1)$/.test(new URL(cloud).hostname);

await fs.rm(out, { recursive: true, force: true });
await fs.cp(path.join(here, "src"), out, { recursive: true });

const manifest = JSON.parse(await fs.readFile(path.join(out, "manifest.json"), "utf8"));
manifest.host_permissions = manifest.host_permissions.map((p) => (p === "__CLOUD__/*" ? pattern(cloud) : p === "__STORAGE__/*" ? pattern(storage) : p));
if (store) delete manifest.key;
manifest.externally_connectable.matches = [pattern(cloud)];
if (local) {
  manifest.name = "relay (dev)";
  manifest.host_permissions.push("http://localhost/*", "http://127.0.0.1/*");
}
await fs.writeFile(path.join(out, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");

const bg = path.join(out, "background.js");
await fs.writeFile(bg, (await fs.readFile(bg, "utf8")).replace('const CLOUD = "__CLOUD__";', `const CLOUD = ${JSON.stringify(cloud)};`));

const toolbar = await fs.readFile(path.join(repo, "client/relay.js"), "utf8");
for (const marker of ['const MODE = "local";', '"__RELAY_CLOUD__"']) if (!toolbar.includes(marker)) throw new Error(`client/relay.js has no ${marker}`);
await fs.writeFile(path.join(out, "relay.js"), toolbar.replace('const MODE = "local";', 'const MODE = "extension";').replace('"__RELAY_CLOUD__"', JSON.stringify(cloud)));

if (store) {
  const { execFileSync } = await import("node:child_process");
  const zip = path.join(here, `relay-${manifest.version}.zip`);
  await fs.rm(zip, { force: true });
  execFileSync("zip", ["-qr", "-X", zip, "."], { cwd: out });
  console.log(`built ${path.relative(repo, zip)} for the Chrome Web Store (${cloud})`);
} else console.log(`built ${path.relative(repo, out)} for ${cloud}`);
