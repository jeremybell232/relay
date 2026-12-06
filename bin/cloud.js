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

const HELP = `relay login [--cloud <url>] [--no-browser]   sign this computer in to relay cloud
relay logout                                 sign out (the token stops working)
relay whoami                                 who you're signed in as
relay projects                               your teams and their projects`;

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

export async function runCloudCommand(cmd, args) {
  try {
    if (cmd === "login") return await login(args);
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
