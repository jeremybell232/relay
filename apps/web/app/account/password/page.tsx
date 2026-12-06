import { redirect } from "next/navigation";
import { env } from "@/lib/env";
import { supabaseForUser } from "@/lib/supabase/server";
import { PasswordForm } from "./password-form";

// Where a password-reset email lands (through /auth/callback, which signs you in).
export default async function SetPassword({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  const dest = next?.startsWith("/") && !next.startsWith("//") ? next : "/projects";
  const { data } = await (await supabaseForUser()).auth.getUser();
  if (!data.user) redirect(`/login?error=${encodeURIComponent("That reset link has expired. Ask for a new one.")}`);
  return (
    <main className="shell auth">
      <PasswordForm url={env.supabaseUrl} anonKey={env.supabaseAnonKey} email={data.user.email || ""} next={dest} />
    </main>
  );
}
