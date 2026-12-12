import { NextResponse } from "next/server";
import type { EmailOtpType } from "@supabase/supabase-js";
import { supabaseForUser } from "@/lib/supabase/server";
import { stashIfAdding } from "@/lib/accounts";

// Where every sign-in comes back: Google, Microsoft or Slack, and the links in
// confirmation and password-reset emails. Accepts either a PKCE `code` (sign-in
// providers and the default email links; only works in the browser that asked for it)
// or a `token_hash` + `type` (an email template pointing here directly; works in any
// browser).
export async function GET(req: Request) {
  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const next = url.searchParams.get("next");
  const dest = next?.startsWith("/") && !next.startsWith("//") ? next : "/projects";
  const tokenHash = url.searchParams.get("token_hash");
  const type = url.searchParams.get("type") as EmailOtpType | null;
  // The provider said no (you cancelled, or it isn't set up right).
  const refused = url.searchParams.get("error_description") || url.searchParams.get("error");
  if (refused) {
    const why = /access_denied|cancel/i.test(refused) ? "Sign-in was cancelled." : `Couldn't sign in: ${refused}`;
    return NextResponse.redirect(new URL(`/login?error=${encodeURIComponent(why)}&next=${encodeURIComponent(dest)}`, url.origin));
  }
  if ((tokenHash && type) || code) await stashIfAdding();
  if (tokenHash && type) {
    const { error } = await (await supabaseForUser()).auth.verifyOtp({ token_hash: tokenHash, type });
    if (!error) return NextResponse.redirect(new URL(dest, url.origin));
  } else if (code) {
    const { error } = await (await supabaseForUser()).auth.exchangeCodeForSession(code);
    if (!error) return NextResponse.redirect(new URL(dest, url.origin));
  }
  return NextResponse.redirect(new URL(`/login?error=${encodeURIComponent("That link didn't work. Try again.")}&next=${encodeURIComponent(dest)}`, url.origin));
}
