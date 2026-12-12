import type { ReactNode } from "react";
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

const icon = (d: ReactNode) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{d}</svg>;

export default async function Login({ searchParams }: Props) {
  const { next, error, mode } = await searchParams;
  // Adding an account to the one you're signed in to (the account menu's "Add account").
  const adding = (await isAdding()) && !!(await (await supabaseForUser()).auth.getUser()).data.user;
  return (
    <main className={`signin ${fonts}`}>
      <aside className="visual" aria-hidden="true">
        <Link className="brand" href="/" tabIndex={-1}><Mark /><span>relay</span></Link>
        <div className="stage">
          <div className="card">
            <div className="tabs">
              <span className="tab on">{icon(<path d="M4 19.5V12a8 8 0 1 1 8 8H4.5z" />)}Comment</span>
              <span className="tab">{icon(<><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" /></>)}Copy for AI agent</span>
            </div>
            <div className="card-body">
              <p><b>Ana</b> commented on <b>Watch a demo</b>. The link further down says it’s 2 minutes, so say that here too.</p>
              <div className="targets">
                <span className="target on"><i />Home</span>
                <span className="target"><i />Pricing</span>
                <span className="target"><i />Sign up</span>
                <span className="target"><i />Members</span>
              </div>
              <div className="progress"><span /></div>
              <div className="progress-meta"><span>Comments resolved</span><span>5 / 8</span></div>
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
