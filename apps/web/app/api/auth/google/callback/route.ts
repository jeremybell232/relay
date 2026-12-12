import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { googleClientId, googleClientSecret } from "@/lib/env";
import { COOKIE, COOKIE_PATH, callbackUrl, safeNext } from "@/lib/google-auth";
import { supabaseForUser } from "@/lib/supabase/server";
import { stashIfAdding } from "@/lib/accounts";

// Google sends the browser back here with a one-time code. It's swapped for Google's ID
// token, which Supabase checks and turns into a session (set as cookies).
export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const jar = await cookies();
  let saved: { state?: string; next?: string } = {};
  try {
    saved = JSON.parse(jar.get(COOKIE)?.value || "{}");
  } catch {}
  jar.delete({ name: COOKIE, path: COOKIE_PATH });
  const next = safeNext(saved.next);
  const fail = (message: string) => NextResponse.redirect(new URL(`/login?next=${encodeURIComponent(next)}&error=${encodeURIComponent(message)}`, req.url));
  if (params.get("error")) return fail(params.get("error") === "access_denied" ? "Sign-in was cancelled." : "Couldn't sign in with Google. Try again.");
  const code = params.get("code");
  if (!code || !saved.state || params.get("state") !== saved.state) return fail("That sign-in expired. Try again.");
  if (!googleClientId || !googleClientSecret) return fail("Google sign-in isn't set up.");

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code, client_id: googleClientId, client_secret: googleClientSecret, redirect_uri: callbackUrl(req), grant_type: "authorization_code" }),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok || typeof out.id_token !== "string") {
    console.warn("[relay] Google code exchange failed", res.status, out.error);
    return fail("Google didn't accept that sign-in. Try again.");
  }
  await stashIfAdding();
  const { error } = await (await supabaseForUser()).auth.signInWithIdToken({ provider: "google", token: out.id_token });
  if (error) return fail(error.message);
  return NextResponse.redirect(new URL(next, req.url));
}
