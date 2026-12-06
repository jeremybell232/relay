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
import path from "node:path";
import fs from "node:fs/promises";
import readline from "node:readline/promises";

const HELP = `relay login [--cloud <url>] [--no-browser]   sign this computer in to relay cloud
relay logout                                 sign out (the token stops working)
relay whoami                                 who you're signed in as
relay projects                               your teams and their projects
relay link [project-id] [--dir <folder>]     snap this folder into a cloud project
relay unlink [--dir <folder>]                back to snapping into <folder>.relay/`;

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

async function link(args) {
  const auth = await signedIn();
  const root = folderOf(args);
  const me = await cloudFetch(auth, "/api/me");
  const editable = me.teams.filter((t) => t.role !== "commenter").flatMap((t) => t.projects.map((p) => ({ ...p, team: t.name })));
  const wanted = args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--dir");
  let project = wanted && editable.find((p) => p.id === wanted || p.name.toLowerCase() === wanted.toLowerCase());
  if (wanted && !project) throw new Error(`No project "${wanted}" that you can add snapshots to. See \`relay projects\`.`);
  if (!project) {
    if (!editable.length) throw new Error(`You don't have any projects you can add snapshots to yet. Create one at ${auth.url}/projects`);
    if (!process.stdin.isTTY) throw new Error("Say which project: relay link <project-id>  (see `relay projects`)");
    editable.forEach((p, i) => console.log(`  ${i + 1}. ${p.team} / ${p.name}`));
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const answer = (await rl.question(`Snap ${path.basename(root)} (${root}) into which project? Number or name: `)).trim();
    rl.close();
    // A number from the list, or (the start of) a project's name.
    const lower = answer.toLowerCase();
    const named = editable.filter((p) => p.name.toLowerCase() === lower);
    const starts = editable.filter((p) => lower && p.name.toLowerCase().startsWith(lower));
    project = /^\d+$/.test(answer) ? editable[Number(answer) - 1] : named[0] || (starts.length === 1 ? starts[0] : null);
    if (!project) throw new Error(answer ? `"${answer}" isn't one of the projects listed. Nothing linked.` : "Nothing linked.");
  }
  const target = { url: auth.url, projectId: project.id, name: project.name };
  await setLink(root, target);
  console.log(`Linked ${root}\n  snapshots now go to "${project.name}" (${project.team}): ${projectUrl(target)}`);
  const local = await fs.readdir(path.join(root, `${path.basename(root)}.relay`, "snaps")).catch(() => []);
  const count = local.filter((f) => f.endsWith(".json")).length;
  if (count) console.log(`  The ${count} snapshot${count === 1 ? "" : "s"} already in ${path.basename(root)}.relay/ stay there.`);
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
