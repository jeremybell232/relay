// Where `relay login` keeps its token, per computer (not per project):
//   macOS/Linux  ~/.config/relay/auth.json    Windows  %APPDATA%\relay\auth.json
// RELAY_CONFIG_DIR overrides the folder (tests use a temp one).
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export const DEFAULT_CLOUD = "https://relay-web-rho.vercel.app";

export function configDir() {
  if (process.env.RELAY_CONFIG_DIR) return process.env.RELAY_CONFIG_DIR;
  if (process.platform === "win32") return path.join(process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"), "relay");
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "relay");
}
const authFile = () => path.join(configDir(), "auth.json");

/** @returns {Promise<{ url: string, token: string, email: string | null } | null>} */
export async function readAuth() {
  try {
    const a = JSON.parse(await fs.readFile(authFile(), "utf8"));
    return a?.url && a?.token ? a : null;
  } catch {
    return null;
  }
}

export async function writeAuth(auth) {
  await fs.mkdir(configDir(), { recursive: true, mode: 0o700 });
  const tmp = `${authFile()}.${process.pid}.tmp`;
  // Readable by you only: it's a password for your relay account.
  await fs.writeFile(tmp, JSON.stringify({ ...auth, savedAt: new Date().toISOString() }, null, 2), { mode: 0o600 });
  await fs.rename(tmp, authFile());
}

export async function clearAuth() {
  await fs.rm(authFile(), { force: true });
}

export const cloudUrl = (saved) => (process.env.RELAY_CLOUD || saved?.url || DEFAULT_CLOUD).replace(/\/+$/, "");

/** A fetch to the cloud API as the signed-in user. Throws with the server's message. */
export async function cloudFetch(auth, pathname, init = {}) {
  const res = await fetch(`${auth.url}${pathname}`, {
    ...init,
    headers: { authorization: `Bearer ${auth.token}`, ...(init.body ? { "content-type": "application/json" } : {}), ...init.headers },
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw Object.assign(new Error(body?.error || `${res.status} ${res.statusText}`), { status: res.status });
  return body;
}
