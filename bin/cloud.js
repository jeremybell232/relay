// relay login | logout | whoami | projects — signing this computer's relay in to a
// relay cloud account. The token lives in packages/server/src/cloud-config.js's file.
//
// login: like `gh auth login --web`. Listen on 127.0.0.1, open the browser at the cloud's
// /cli/login page; you approve there, and the browser comes back to us with a one-time
// code, which we swap for a token along with a secret that never left this process (PKCE).
import http from "node:http";
import os from "node:os";
import { randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { cloudFetch, cloudUrl, clearAuth, readAuth, writeAuth } from "../packages/server/src/cloud-config.js";
import { sha256url } from "../packages/server/src/cli-auth.js";
import { linkFor, projectUrl, setLink } from "../packages/server/src/cloud-link.js";
import { readLocalProject, uploadProject } from "../packages/server/src/cloud-upload.js";
import path from "node:path";
import fs from "node:fs/promises";
import readline from "node:readline/promises";

const HELP = `relay login [--cloud <url>] [--no-browser]   sign this computer in to relay cloud
relay logout                                 sign out (the token stops working)
relay whoami                                 who you're signed in as
relay projects                               your teams and their projects
relay link [project-id] [--dir <folder>]     snap this folder into a cloud project
relay unlink [--dir <folder>]                back to snapping into <folder>.relay/
relay upload [project-id] [--yes]            copy <folder>.relay/'s snapshots, pages and notes to a cloud project`;

function openBrowser(url) {
  const [cmd, a] = process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["cmd", ["/c", "start", "", url.replace(/&/g, "^&")]] : ["xdg-open", [url]];
  execFile(cmd, a, () => {});
}

const page = (title, text) =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font:14px Inter,system-ui,sans-serif;display:grid;place-items:center;height:90vh;margin:0;background:#f5f5f5;color:#1e1e1e"><div style="text-align:center"><h1 style="font-size:20px;font-weight:600">${title}</h1><p style="color:#6b6b6b">${text}</p></div>`;

// A name you'd recognise for this computer ("Jeremy's MacBook Pro"), for the token's label.
function computerName() {
  if (process.platform !== "darwin") return Promise.resolve(os.hostname());
  return new Promise((r) => execFile("scutil", ["--get", "ComputerName"], (err, out) => r(err ? os.hostname() : out.trim() || os.hostname())));
}

async function login(args) {
  const flag = (n) => (args.includes(`--${n}`) ? args[args.indexOf(`--${n}`) + 1] : undefined);
  const url = (flag("cloud") || cloudUrl(await readAuth())).replace(/\/+$/, "");
  const state = randomBytes(18).toString("base64url");
  const verifier = randomBytes(48).toString("base64url");
  const name = await computerName();

  const code = await new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const u = new URL(req.url, "http://127.0.0.1");
      if (u.pathname !== "/callback" || u.searchParams.get("state") !== state) {
        res.writeHead(404).end();
        return;
      }
      const err = u.searchParams.get("error");
      const c = u.searchParams.get("code");
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(err || !c ? page("Sign-in cancelled", "Nothing was changed. You can close this tab.") : page("You're signed in", "relay on this computer is signed in. You can close this tab and go back to your terminal."));
      clearTimeout(timer);
      server.close();
      err || !c ? reject(new Error("Sign-in cancelled.")) : resolve(c);
    });
    const timer = setTimeout(() => {
      server.close();
      reject(new Error("Timed out waiting for the browser. Run `relay login` again."));
    }, 10 * 60_000);
    server.listen(0, "127.0.0.1", () => {
      const q = new URLSearchParams({ port: String(server.address().port), state, challenge: sha256url(verifier), name: name.replace(/\.local$/, "") });
      const link = `${url}/cli/login?${q}`;
      console.log(`Opening your browser to sign in…\nIf it doesn't open, go to:\n  ${link}\n`);
      if (!args.includes("--no-browser")) openBrowser(link);
    });
  });

  const res = await fetch(`${url}/api/cli/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code, verifier }) });
  const body = await res.json().catch(() => null);
  if (!res.ok || !body?.token) throw new Error(body?.error || `Sign-in failed (${res.status}).`);
  await writeAuth({ url, token: body.token, email: body.email });
  console.log(`Signed in to ${url} as ${body.email ?? "you"}.`);
}

async function signedIn() {
  const auth = await readAuth();
  if (!auth) throw new Error("Not signed in. Run `relay login`.");
  return auth;
}

const folderOf = (args) => path.resolve(args.includes("--dir") ? args[args.indexOf("--dir") + 1] : process.cwd());

// Which cloud project: named on the command line (id or name), else asked for.
async function chooseProject(auth, args, root, verb) {
  const me = await cloudFetch(auth, "/api/me");
  const editable = me.teams.filter((t) => t.role !== "commenter").flatMap((t) => t.projects.map((p) => ({ ...p, team: t.name })));
  const flagged = args.includes("--project") ? args[args.indexOf("--project") + 1] : null;
  const wanted = flagged || args.find((a, i) => !a.startsWith("--") && !["--dir", "--project"].includes(args[i - 1]));
  if (wanted) {
    const project = editable.find((p) => p.id === wanted || p.name.toLowerCase() === wanted.toLowerCase());
    if (!project) throw new Error(`No project "${wanted}" that you can add snapshots to. See \`relay projects\`.`);
    return project;
  }
  if (!editable.length) throw new Error(`You don't have any projects you can add snapshots to yet. Create one at ${auth.url}/projects`);
  if (!process.stdin.isTTY) throw new Error(`Say which project: relay ${verb} <project-id>  (see \`relay projects\`)`);
  editable.forEach((p, i) => console.log(`  ${i + 1}. ${p.team} / ${p.name}`));
  const answer = await ask(`${verb === "link" ? "Snap" : "Upload"} ${path.basename(root)} (${root}) into which project? Number or name: `);
  // A number from the list, or (the start of) a project's name.
  const lower = answer.toLowerCase();
  const named = editable.filter((p) => p.name.toLowerCase() === lower);
  const starts = editable.filter((p) => lower && p.name.toLowerCase().startsWith(lower));
  const project = /^\d+$/.test(answer) ? editable[Number(answer) - 1] : named[0] || (starts.length === 1 ? starts[0] : null);
  if (!project) throw new Error(answer ? `"${answer}" isn't one of the projects listed. Nothing changed.` : "Nothing changed.");
  return project;
}

async function ask(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

async function link(args) {
  const auth = await signedIn();
  const root = folderOf(args);
  const project = await chooseProject(auth, args, root, "link");
  const target = { url: auth.url, projectId: project.id, name: project.name };
  await setLink(root, target);
  console.log(`Linked ${root}\n  snapshots now go to "${project.name}" (${project.team}): ${projectUrl(target)}`);
  const local = await fs.readdir(path.join(root, `${path.basename(root)}.relay`, "snaps")).catch(() => []);
  const count = local.filter((f) => f.endsWith(".json")).length;
  if (count) console.log(`  The ${count} snapshot${count === 1 ? "" : "s"} already in ${path.basename(root)}.relay/ stay there. \`relay upload\` copies them to the project.`);
}

const mb = (n) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;

// relay upload: copies the folder's local snapshots, pages and notes to a cloud project
// (the one it's linked to, or one you pick, which it then links to).
async function upload(args) {
  const auth = await signedIn();
  const root = folderOf(args);
  const local = await readLocalProject(root);
  if (!local.snapshots.length) return console.log(`No snapshots in ${path.basename(root)}.relay/ to upload.`);
  const linked = await linkFor(root);
  const asked = args.includes("--project") || args.some((a, i) => !a.startsWith("--") && !["--dir", "--project"].includes(args[i - 1]));
  let target;
  if (linked && !asked) {
    if (linked.url !== auth.url) throw new Error(`This folder is linked to ${linked.url}, but you're signed in to ${auth.url}.`);
    target = linked;
  } else {
    const project = await chooseProject(auth, args, root, "upload");
    target = { url: auth.url, projectId: project.id, name: project.name };
  }

  // What's about to leave this computer: pages captured from local servers can hold
  // anything, so say where they came from before uploading.
  console.log(`\nUpload ${path.basename(root)}.relay/ to "${target.name}" (${projectUrl(target)}):`);
  console.log(`  ${plural(local.snapshots.length, "snapshot")} (${mb(local.bytes)}), ${plural(local.pages, "page")}, ${plural(local.notes, "note")}`);
  console.log(`  captured from: ${local.origins.map(([o, n]) => `${o} (${n})`).join(", ")}`);
  console.log(`  Everyone in the project's team will be able to see them. Your local copy stays as it is.`);
  if (!args.includes("--yes")) {
    if (!process.stdin.isTTY) throw new Error("Add --yes to upload without being asked.");
    if (!/^y(es)?$/i.test(await ask("Upload? [y/N] "))) return console.log("Nothing uploaded.");
  }

  const tty = process.stdout.isTTY;
  const result = await uploadProject(auth, target, root, local, {
    progress: (done, total) => {
      if (tty) process.stdout.write(`\r  uploading ${done}/${total}…`);
    },
  });
  if (tty) process.stdout.write("\n");
  console.log(`Uploaded ${plural(result.snapshots, "snapshot")} to "${target.name}": ${projectUrl(target)}`);
  if (!linked) {
    await setLink(root, target);
    console.log(`  This folder is now linked to it too: new snapshots go there (relay unlink to stop).`);
  }
}

async function unlink(args) {
  const root = folderOf(args);
  const was = await linkFor(root);
  if (!was) return console.log(`${root} isn't linked.`);
  await setLink(root, null);
  console.log(`Unlinked. Snapshots from ${path.basename(root)} go to ${path.basename(root)}.relay/ again.`);
  const waiting = (await fs.readdir(path.join(root, `${path.basename(root)}.relay`, "outbox")).catch(() => [])).filter((f) => f.endsWith(".json")).length;
  if (waiting) console.log(`  ${waiting} snapshot${waiting === 1 ? " hasn't" : "s haven't"} uploaded yet; they're in ${path.basename(root)}.relay/outbox/ and will go when you link again.`);
}

export async function runCloudCommand(cmd, args) {
  try {
    if (cmd === "login") return await login(args);
    if (cmd === "link") return await link(args);
    if (cmd === "unlink") return await unlink(args);
    if (cmd === "upload") return await upload(args);
    if (cmd === "logout") {
      const auth = await readAuth();
      if (!auth) return console.log("Not signed in.");
      await cloudFetch(auth, "/api/cli/logout", { method: "POST" }).catch(() => {}); // offline: still forget it here
      await clearAuth();
      return console.log(`Signed out of ${auth.url}.`);
    }
    if (cmd === "whoami") {
      const auth = await signedIn();
      const me = await cloudFetch(auth, "/api/me");
      return console.log(`${me.email} on ${auth.url}`);
    }
    if (cmd === "projects") {
      const auth = await signedIn();
      const me = await cloudFetch(auth, "/api/me");
      if (!me.teams.length) return console.log(`No teams yet. Create one at ${auth.url}/projects`);
      for (const t of me.teams) {
        console.log(`${t.name} (${t.role})`);
        if (!t.projects.length) console.log("  no projects yet");
        for (const p of t.projects) console.log(`  ${p.id}  ${p.name}`);
      }
      return;
    }
    console.log(HELP);
  } catch (e) {
    console.error(`relay: ${e.status === 401 ? "Your sign-in has expired or was revoked. Run `relay login`." : e.message}`);
    process.exitCode = 1;
  }
}
