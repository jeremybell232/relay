// relay login / whoami / projects / logout against a stand-in for the cloud.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

const BIN = fileURLToPath(new URL("../bin/relay.js", import.meta.url));

// The cloud: /cli/login approves straight away (as if you'd clicked Sign in).
async function fakeCloud() {
  const calls = [];
  let challenge = null;
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, "http://x");
    let body = "";
    for await (const c of req) body += c;
    calls.push({ path: u.pathname, auth: req.headers.authorization, body });
    const json = (status, v) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(v));
    if (u.pathname === "/cli/login") {
      challenge = u.searchParams.get("challenge");
      const back = new URL(`http://127.0.0.1:${u.searchParams.get("port")}/callback`);
      back.searchParams.set("state", u.searchParams.get("state"));
      back.searchParams.set("code", "the-code");
      return res.writeHead(302, { location: back.toString() }).end();
    }
    if (u.pathname === "/api/cli/token") {
      const { code, verifier } = JSON.parse(body);
      const ok = code === "the-code" && createHash("sha256").update(verifier).digest("base64url") === challenge;
      return ok ? json(200, { token: "rly_secret", email: "alice@example.com" }) : json(400, { error: "bad code" });
    }
    if (req.headers.authorization !== "Bearer rly_secret") return json(401, { error: "Sign in first" });
    if (u.pathname === "/api/me") return json(200, { email: "alice@example.com", teams: [{ id: "o1", name: "Design", role: "owner", projects: [{ id: "p-1", name: "Checkout" }] }] });
    if (u.pathname === "/api/cli/logout") return json(200, { ok: true });
    json(404, { error: "Not found" });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}`, calls, close: () => server.close() };
}

function relay(args, env, onLine) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [BIN, ...args], { env: { ...process.env, ...env } });
    let out = "";
    let err = "";
    p.stdout.on("data", (d) => {
      out += d;
      onLine?.(out);
    });
    p.stderr.on("data", (d) => (err += d));
    p.on("close", (code) => resolve({ code, out, err }));
  });
}

test("relay login, whoami, projects, logout", async () => {
  const cloud = await fakeCloud();
  const cfg = await fs.mkdtemp(path.join(os.tmpdir(), "relay-cfg-"));
  const env = { RELAY_CONFIG_DIR: cfg, RELAY_CLOUD: "" };
  try {
    let opened = false;
    const login = await relay(["login", "--cloud", cloud.url, "--no-browser"], env, (out) => {
      const link = out.match(/(http:\/\/127\.0\.0\.1:\d+\/cli\/login\?\S+)/)?.[1];
      if (link && !opened) {
        opened = true;
        // The "browser": a wrong state is ignored, then the real redirect lands.
        const port = new URL(link).searchParams.get("port");
        fetch(`http://127.0.0.1:${port}/callback?state=wrong&code=x`).then((r) => assert.equal(r.status, 404)).then(() => fetch(link));
      }
    });
    assert.equal(login.code, 0, login.err);
    assert.match(login.out, /Signed in to .* as alice@example.com/);
    const auth = JSON.parse(await fs.readFile(path.join(cfg, "auth.json"), "utf8"));
    assert.equal(auth.token, "rly_secret");
    assert.equal(auth.url, cloud.url);
    if (process.platform !== "win32") assert.equal((await fs.stat(path.join(cfg, "auth.json"))).mode & 0o777, 0o600);

    const who = await relay(["whoami"], env);
    assert.equal(who.out.trim(), `alice@example.com on ${cloud.url}`);
    const projects = await relay(["projects"], env);
    assert.match(projects.out, /Design \(owner\)\n\s+p-1\s+Checkout/);

    const out = await relay(["logout"], env);
    assert.match(out.out, /Signed out/);
    assert.ok(cloud.calls.some((c) => c.path === "/api/cli/logout" && c.auth === "Bearer rly_secret"));
    await assert.rejects(fs.access(path.join(cfg, "auth.json")));
    const after = await relay(["whoami"], env);
    assert.equal(after.code, 1);
    assert.match(after.err, /Not signed in/);
  } finally {
    cloud.close();
    await fs.rm(cfg, { recursive: true, force: true });
  }
});

test("relay whoami with a revoked token says to log in again", async () => {
  const cloud = await fakeCloud();
  const cfg = await fs.mkdtemp(path.join(os.tmpdir(), "relay-cfg-"));
  try {
    await fs.writeFile(path.join(cfg, "auth.json"), JSON.stringify({ url: cloud.url, token: "revoked" }));
    const r = await relay(["whoami"], { RELAY_CONFIG_DIR: cfg });
    assert.equal(r.code, 1);
    assert.match(r.err, /expired or was revoked/);
  } finally {
    cloud.close();
    await fs.rm(cfg, { recursive: true, force: true });
  }
});
