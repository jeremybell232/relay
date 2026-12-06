import { NextResponse } from "next/server";
import { googleClientId, googleClientSecret } from "@/lib/env";
import { supabaseForUser } from "@/lib/supabase/server";

// Signing in with Google from relay's own button: the button opens Google's sign-in
// window (Google Identity Services' code flow, from relayhandoff.design, so Google's
// prompt names this site rather than the Supabase address), which hands the page a
// one-time code. Here the code is swapped for Google's ID token, which Supabase checks
// and turns into a session (set as cookies on this response).
export async function POST(req: Request) {
  if (!googleClientId || !googleClientSecret) return NextResponse.json({ error: "Google sign-in isn't set up" }, { status: 404 });
  // Only from our own pages.
  const origin = req.headers.get("origin");
  if (!origin || origin !== new URL(req.url).origin) return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  const { code } = await req.json().catch(() => ({}));
  if (typeof code !== "string" || !code) return NextResponse.json({ error: "Missing code" }, { status: 400 });

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code, client_id: googleClientId, client_secret: googleClientSecret, redirect_uri: "postmessage", grant_type: "authorization_code" }),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok || typeof out.id_token !== "string") {
    console.warn("[relay] Google code exchange failed", res.status, out.error);
    return NextResponse.json({ error: "Google didn't accept that sign-in. Try again." }, { status: 400 });
  }
  const { error } = await (await supabaseForUser()).auth.signInWithIdToken({ provider: "google", token: out.id_token });
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  return NextResponse.json({ ok: true });
}
