import { LoginForm, type Provider } from "./login-form";
import { isAdding } from "@/lib/accounts";
import { supabaseForUser } from "@/lib/supabase/server";
import { env, googleClientId, googleClientSecret } from "@/lib/env";

// Supabase says which sign-in methods are switched on (Authentication › Sign In /
// Providers). A provider shows a button only once it is, so nobody lands on an error.
const PROVIDERS: Provider[] = ["google", "azure", "slack_oidc"];
async function enabledProviders(): Promise<Provider[]> {
  try {
    const res = await fetch(`${env.supabaseUrl}/auth/v1/settings`, { headers: { apikey: env.supabaseAnonKey }, next: { revalidate: 60 } });
    const s = await res.json();
    return PROVIDERS.filter((p) => s.external?.[p]);
  } catch {
    return [];
  }
}

export default async function Login({ searchParams }: { searchParams: Promise<{ next?: string; error?: string; mode?: string }> }) {
  const { next, error, mode } = await searchParams;
  // Adding an account to the one you're signed in to (the account menu's "Add account").
  const adding = (await isAdding()) && !!(await (await supabaseForUser()).auth.getUser()).data.user;
  return (
    <main className="shell auth">
      <LoginForm
        url={env.supabaseUrl}
        anonKey={env.supabaseAnonKey}
        next={next?.startsWith("/") && !next.startsWith("//") ? next : "/projects"}
        providers={await enabledProviders()}
        initialMode={mode === "signup" ? "signup" : "signin"}
        initialError={error}
        adding={adding}
        googleSignIn={!!(googleClientId && googleClientSecret)}
      />
    </main>
  );
}
