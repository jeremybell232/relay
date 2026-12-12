// Several accounts in one browser. One is signed in (Supabase's own cookies, as ever);
// the others wait in a cookie page scripts can't read, each with the refresh token that
// signs it back in. A refresh token works once and the signed-in account's keeps
// changing, so an account is put away (stashed) at the moment another takes its place,
// and the signed-in one's own entry here, if it has one, is out of date and ignored.
import { cookies } from "next/headers";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { supabaseForUser } from "@/lib/supabase/server";
import { db } from "@/lib/db";
import { env } from "@/lib/env";

const ACCOUNTS = "relay-accounts";
const ADDING = "relay-adding";
export const MAX_OTHERS = 5;
type Stored = { id: string; email: string; name: string; token: string };
export type OtherAccount = { id: string; email: string; name: string };

const options = (maxAge: number) => ({ httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax" as const, path: "/", maxAge });

async function read(): Promise<Stored[]> {
  try {
    const list = JSON.parse((await cookies()).get(ACCOUNTS)?.value || "[]");
    return Array.isArray(list) ? list.filter((a) => a && [a.id, a.email, a.name, a.token].every((v) => typeof v === "string")) : [];
  } catch {
    return [];
  }
}
async function write(list: Stored[]) {
  const jar = await cookies();
  if (list.length) jar.set(ACCOUNTS, JSON.stringify(list.slice(0, MAX_OTHERS + 1)), options(400 * 86400));
  else jar.delete(ACCOUNTS);
}

// The accounts you could switch to. Names only come from this browser's own cookie:
// looking people up by an id found in it would let anyone read anyone's email.
export const otherAccounts = async (current: string): Promise<OtherAccount[]> =>
  (await read()).filter((a) => a.id !== current).map(({ id, email, name }) => ({ id, email, name }));

// "Add account" was pressed: the next sign-in joins the current account rather than
// replacing it. The current one stays signed in until then, so backing out loses nothing.
export const startAdding = async () => (await cookies()).set(ADDING, "1", options(3600));
export const isAdding = async () => (await cookies()).has(ADDING);

// Put the signed-in account away. Call right before another one signs in.
async function stash(supabase: SupabaseClient) {
  const { data: who } = await supabase.auth.getUser();
  const { data } = await supabase.auth.getSession();
  if (!who.user || !data.session) return;
  const { id, email = "" } = who.user;
  const [profile] = await db.q("select name from profiles where id = $1", [id]);
  const entry = { id, email, name: profile?.name || email.split("@")[0], token: data.session.refresh_token };
  await write([entry, ...(await read()).filter((a) => a.id !== id)]);
}
export async function stashIfAdding() {
  if (await isAdding()) await stash(await supabaseForUser());
}

// A stashed account's session, or null if it has ended (signed out on another device,
// say). On a client of its own: a refused token would sign the current account out.
async function wake(a: Stored) {
  const client = createClient(env.supabaseUrl, env.supabaseAnonKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data } = await client.auth.refreshSession({ refresh_token: a.token });
  return data.session && data.user?.id === a.id ? { client, session: data.session } : null;
}

// Signs in as a stashed account, putting the current one away. False: it has ended.
export async function switchTo(id: string): Promise<boolean> {
  const account = (await read()).find((a) => a.id === id);
  if (!account) return false;
  const awake = await wake(account);
  if (!awake) {
    await write((await read()).filter((a) => a.id !== id));
    return false;
  }
  const supabase = await supabaseForUser();
  await stash(supabase);
  const { access_token, refresh_token } = awake.session;
  const { error } = await supabase.auth.setSession({ access_token, refresh_token });
  if (error) return false;
  await write((await read()).filter((a) => a.id !== id));
  (await cookies()).delete(ADDING);
  return true;
}

// After signing out: carry on as the next account that still works, if there is one.
export async function switchToNext(signedOut: string): Promise<boolean> {
  await write((await read()).filter((a) => a.id !== signedOut));
  for (const a of await read()) if (await switchTo(a.id)) return true;
  return false;
}

// Signs the stashed accounts out for good. Returns who they were.
export async function endOthers(current: string): Promise<string[]> {
  const ended: string[] = [];
  for (const a of (await read()).filter((x) => x.id !== current)) {
    const awake = await wake(a).catch(() => null);
    if (!awake) continue;
    await awake.client.auth.signOut();
    ended.push(a.id);
  }
  await write([]);
  (await cookies()).delete(ADDING);
  return ended;
}
