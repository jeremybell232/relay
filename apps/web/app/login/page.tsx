import Link from "next/link";
import { LoginForm, type Provider } from "./login-form";
import { isAdding } from "@/lib/accounts";
import { supabaseForUser } from "@/lib/supabase/server";
import { fonts } from "../fonts";
import { Mark } from "../mark";
import "./login.css";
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

type Props = { searchParams: Promise<{ next?: string; error?: string; mode?: string }> };

export async function generateMetadata({ searchParams }: Props) {
  return { title: (await searchParams).mode === "signup" ? "Sign up · relay" : "Log in · relay" };
}

export default async function Login({ searchParams }: Props) {
  const { next, error, mode } = await searchParams;
  // Adding an account to the one you're signed in to (the account menu's "Add account").
  const adding = (await isAdding()) && !!(await (await supabaseForUser()).auth.getUser()).data.user;
  return (
    <main className={`signin ${fonts}`}>
      <aside className="visual" aria-hidden="true">
        <Link className="brand" href="/" tabIndex={-1}><Mark /><span>relay</span></Link>
        <div className="stage">
          <div className="scene">
            <div className="frames">
              <figure><figcaption><b>Home</b>1280</figcaption><div className="pg desk"><i /><i /><i className="hit"><em className="pin">A</em></i><i /></div></figure>
              <figure><figcaption>390</figcaption><div className="pg phone"><i /><i /><i /><i /></div></figure>
            </div>
            <div className="thread">
              <p><em>A</em><span><b>Ana</b> The link further down says it’s 2 minutes. Say that here too.</span></p>
              <p><em className="kit">K</em><span><b>Kit</b> Good call. Changing it.</span></p>
            </div>
          </div>
        </div>
        <p className="tagline">One snap away<span>from useful feedback.</span></p>
      </aside>
      <section className="panel">
        <div className="form-wrap">
          <Link className="brand mobile-brand" href="/"><Mark /><span>relay</span></Link>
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
        </div>
      </section>
    </main>
  );
}
