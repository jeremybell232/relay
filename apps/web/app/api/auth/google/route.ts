import { NextResponse } from "next/server";
import { googleClientId, googleClientSecret } from "@/lib/env";
import { COOKIE, COOKIE_PATH, callbackUrl, safeNext } from "@/lib/google-auth";

// Signing in with Google, in the same window: relay's button comes here, and this sends
// the browser to Google's sign-in page. Google's page names relayhandoff.design (where
// it returns to, /api/auth/google/callback) rather than the Supabase address that
// Supabase's own Google sign-in shows.

export async function GET(req: Request) {
  const next = safeNext(new URL(req.url).searchParams.get("next"));
  if (!googleClientId || !googleClientSecret) return NextResponse.redirect(new URL(`/login?next=${encodeURIComponent(next)}`, req.url));
  const state = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
  const auth = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  auth.search = new URLSearchParams({ client_id: googleClientId, redirect_uri: callbackUrl(req), response_type: "code", scope: "openid email profile", state, prompt: "select_account" }).toString();
  const res = NextResponse.redirect(auth);
  // Ties Google's answer to this browser (and remembers where to go after).
  res.cookies.set(COOKIE, JSON.stringify({ state, next }), { httpOnly: true, secure: new URL(req.url).protocol === "https:", sameSite: "lax", path: COOKIE_PATH, maxAge: 600 });
  return res;
}
