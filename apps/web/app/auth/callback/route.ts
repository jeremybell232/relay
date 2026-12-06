import { NextResponse } from "next/server";
import { supabaseForUser } from "@/lib/supabase/server";

// Where the sign-in email's link lands: swaps its code for a session cookie.
export async function GET(req: Request) {
  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const next = url.searchParams.get("next");
  const dest = next?.startsWith("/") && !next.startsWith("//") ? next : "/projects";
  if (code) {
    const { error } = await (await supabaseForUser()).auth.exchangeCodeForSession(code);
    if (!error) return NextResponse.redirect(new URL(dest, url.origin));
  }
  return NextResponse.redirect(new URL(`/login?error=${encodeURIComponent("That link didn't work. Try again.")}`, url.origin));
}
