import { NextResponse } from "next/server";
import type { EmailOtpType } from "@supabase/supabase-js";
import { supabaseForUser } from "@/lib/supabase/server";

// Where the sign-in email's link lands. Accepts either a PKCE `code` (the
// default email link; only works in the browser that asked for it) or a
// `token_hash` + `type` (an email template pointing here directly; works in
// any browser).
export async function GET(req: Request) {
  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const next = url.searchParams.get("next");
  const dest = next?.startsWith("/") && !next.startsWith("//") ? next : "/projects";
  const tokenHash = url.searchParams.get("token_hash");
  const type = url.searchParams.get("type") as EmailOtpType | null;
  if (tokenHash && type) {
    const { error } = await (await supabaseForUser()).auth.verifyOtp({ token_hash: tokenHash, type });
    if (!error) return NextResponse.redirect(new URL(dest, url.origin));
  } else if (code) {
    const { error } = await (await supabaseForUser()).auth.exchangeCodeForSession(code);
    if (!error) return NextResponse.redirect(new URL(dest, url.origin));
  }
  return NextResponse.redirect(new URL(`/login?error=${encodeURIComponent("That link didn't work. Try again.")}`, url.origin));
}
