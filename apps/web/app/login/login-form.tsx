"use client";
import { useRef, useState, type ReactNode } from "react";
import { supabaseBrowser } from "@/lib/supabase/browser";
import { keepCurrentAccount } from "./actions";

export type Provider = "google" | "azure" | "slack_oidc";
type Mode = "signin" | "signup" | "reset";

const NAMES: Record<Provider, string> = { google: "Google", azure: "Microsoft", slack_oidc: "Slack" };

// Sign in with Google, Microsoft (Outlook and work accounts) or Slack, or an email
// and password. Every way in comes back through /auth/callback.
export function LoginForm(props: {
  url: string;
  anonKey: string;
  next: string;
  providers: Provider[];
  initialMode: Mode;
  initialError?: string;
  googleSignIn?: boolean;
  adding?: boolean; // to the account you're already signed in to
}) {
  const { url, anonKey, next, providers } = props;
  const [mode, setMode] = useState<Mode>(props.initialMode);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [shown, setShown] = useState(false);
  const [wrong, setWrong] = useState<{ email?: string; password?: string }>({});
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState(props.initialError || "");
  const [sent, setSent] = useState<string | null>(null); // a confirmation or reset email went out
  const address = email.trim();
  const supabase = () => supabaseBrowser(url, anonKey);
  const callback = (after = next) => `${location.origin}/auth/callback?next=${encodeURIComponent(after)}`;

  async function oauth(provider: Provider) {
    setBusy(provider);
    setError("");
    // relay's own Google sign-in (app/api/auth/google), in this window.
    if (provider === "google" && props.googleSignIn) return location.assign(`/api/auth/google?next=${encodeURIComponent(next)}`);
    const { error } = await supabase().auth.signInWithOAuth({
      provider,
      // Microsoft only shares the address when asked for it.
      options: { redirectTo: callback(), ...(provider === "azure" ? { scopes: "email", ...(props.adding ? { queryParams: { prompt: "select_account" } } : {}) } : {}) },
    });
    if (error) {
      setBusy(null);
      setError(error.message);
    } // otherwise the browser is on its way to the provider
  }

  const emailProblem = (v: string) => (!v.trim() ? "Enter your email address." : /^[^\s@]+@[^\s@]+$/.test(v.trim()) ? undefined : "That doesn’t look like an email address.");
  const passwordProblem = (v: string) => (mode === "reset" ? undefined : !v ? (mode === "signup" ? "Choose a password." : "Enter your password.") : mode === "signup" && v.length < 8 ? "Use at least 8 characters." : undefined);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const problems = { email: emailProblem(email), password: passwordProblem(password) };
    setWrong(problems);
    if (problems.email) return emailRef.current?.focus();
    if (problems.password) return passwordRef.current?.focus();
    setBusy("form");
    setError("");
    if (props.adding && mode !== "reset") {
      try {
        await keepCurrentAccount();
      } catch {
        setBusy(null);
        return setError("Something went wrong. Try again.");
      }
    }
    const auth = supabase().auth;
    if (mode === "signin") {
      const { error } = await auth.signInWithPassword({ email: address, password });
      if (error) {
        setBusy(null);
        return setError(
          error.message === "Invalid login credentials"
            ? "That email and password don't match. If you used to sign in with an emailed link, choose “Forgot password?” to set a password."
            : error.message,
        );
      }
      return location.assign(next);
    }
    if (mode === "signup") {
      const { data, error } = await auth.signUp({ email: address, password, options: { emailRedirectTo: callback() } });
      setBusy(null);
      if (error) return setError(error.message);
      if (data.session) return location.assign(next); // no confirmation needed
      return setSent(`We sent a link to ${address}. Open it to finish creating your account.`);
    }
    const { error } = await auth.resetPasswordForEmail(address, { redirectTo: callback(`/account/password?next=${encodeURIComponent(next)}`) });
    setBusy(null);
    if (error) return setError(error.message);
    setSent(`If ${address} has a relay account, we sent it a link to set a new password.`);
  }

  const switchTo = (m: Mode) => {
    setMode(m);
    setShown(false);
    setError("");
    setWrong({});
    setSent(null);
    // Keep the address in step, so a reload or a bookmark comes back to the same form.
    const at = new URL(location.href);
    at.searchParams.delete("error");
    if (m === "signup") at.searchParams.set("mode", "signup");
    else at.searchParams.delete("mode");
    history.replaceState(history.state, "", at);
    document.title = m === "signup" ? "Sign up · relay" : "Log in · relay";
  };

  if (sent)
    return (
      <div className="done" role="status">
        <div className="done-mark">{icon(<path d="M20 6 9 17l-5-5" />, undefined, 2)}</div>
        <h1>Check your inbox</h1>
        <p className="lede">{sent}</p>
        <button type="button" className="btn btn-alt" onClick={() => switchTo("signin")}>Back to log in</button>
      </div>
    );

  const copy = {
    signin: { tag: "Log in", title: "Welcome back", lede: "Log in to see what’s new on your canvas.", button: "Log in", busy: "Logging in…" },
    signup: { tag: "Sign up", title: "Create your account", lede: "Snap a page and share your first canvas in minutes.", button: "Create account", busy: "Creating account…" },
    reset: { tag: "Reset password", title: "Reset your password", lede: "We’ll email you a link to set a new one.", button: "Email me a link", busy: "Sending…" },
  }[mode];
  return (
    <div>
      <p className="tag"><b>[</b> {copy.tag} <b>]</b></p>
      <h1>{props.adding && mode !== "reset" ? "Add an account" : copy.title}</h1>
      <p className="lede">{props.adding && mode !== "reset" ? "You’ll stay signed in to the one you have." : copy.lede}</p>
      <form onSubmit={submit} noValidate>
        {mode !== "reset" && providers.length > 0 && (
          <>
            <div className="alts">
              {providers.map((p) => (
                <button key={p} type="button" className="btn btn-alt" aria-label={`Continue with ${NAMES[p]}`} disabled={!!busy} onClick={() => oauth(p)}>
                  <ProviderIcon provider={p} />
                  {busy === p ? "Opening…" : NAMES[p]}
                </button>
              ))}
            </div>
            <div className="or">or use your email</div>
          </>
        )}
        <div className="field">
          <label htmlFor="email">Email</label>
          <div className="input">
            {icon(<><rect x="3" y="5" width="18" height="14" rx="2" /><path d="m3.5 6.5 8.5 6 8.5-6" /></>, "lead")}
            <input
              ref={emailRef} id="email" name="email" type="email" required autoComplete="email" placeholder="you@company.com"
              aria-describedby="email-error" aria-invalid={!!wrong.email || undefined} value={email}
              onChange={(e) => { setEmail(e.target.value); if (wrong.email) setWrong({ ...wrong, email: emailProblem(e.target.value) }); }}
              onBlur={() => email && setWrong((w) => ({ ...w, email: emailProblem(email) }))}
            />
          </div>
          <p className="error" id="email-error" aria-live="polite">{wrong.email}</p>
        </div>
        {mode !== "reset" && (
          <div className="field">
            <div className="field-head">
              <label htmlFor="password">Password</label>
              {mode === "signin" && <button type="button" className="link" onClick={() => switchTo("reset")}>Forgot password?</button>}
            </div>
            <div className="input has-toggle">
              {icon(<><rect x="4.5" y="10.5" width="15" height="10" rx="2" /><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3" /></>, "lead")}
              <input
                ref={passwordRef} id="password" name="password" type={shown ? "text" : "password"} required
                autoComplete={mode === "signup" ? "new-password" : "current-password"} placeholder={mode === "signup" ? "At least 8 characters" : "Your password"}
                aria-describedby="password-error" aria-invalid={!!wrong.password || undefined} value={password}
                onChange={(e) => { setPassword(e.target.value); if (wrong.password) setWrong({ ...wrong, password: passwordProblem(e.target.value) }); }}
                onBlur={() => password && setWrong((w) => ({ ...w, password: passwordProblem(password) }))}
              />
              <button type="button" className="reveal" aria-label={shown ? "Hide password" : "Show password"} aria-controls="password" onClick={() => { setShown(!shown); passwordRef.current?.focus(); }}>
                {shown
                  ? icon(<><path d="M3 3l18 18" /><path d="M10.6 5.1A10.8 10.8 0 0 1 12 5c6.4 0 10 7 10 7a17.6 17.6 0 0 1-3.2 4.2M6.6 6.6C3.7 8.4 2 12 2 12s3.6 7 10 7a9.8 9.8 0 0 0 5.4-1.6" /><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" /></>)
                  : icon(<><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" /></>)}
              </button>
            </div>
            <p className="error" id="password-error" aria-live="polite">{wrong.password}</p>
          </div>
        )}
        {mode === "signup" && <p className="fine">How relay handles your data is in the <a href="/privacy">Privacy Policy</a>.</p>}
        <p className="error" role="alert">{error}</p>
        <button className="btn btn-primary" disabled={!!busy}>
          {busy === "form" ? <><span className="spinner" aria-hidden="true" />{copy.busy}</> : <>{copy.button}{icon(<><path d="M5 12h14" /><path d="m13 6 6 6-6 6" /></>, "arrow", 2)}</>}
        </button>
      </form>
      <p className="switch">
        {mode === "signin" ? "New to relay?" : mode === "signup" ? "Already have an account?" : "Remembered it?"}{" "}
        <button type="button" className="link" onClick={() => switchTo(mode === "signin" ? "signup" : "signin")}>{mode === "signin" ? "Create an account" : "Log in"}</button>
      </p>
      {props.adding && <p className="switch"><a className="link" href="/projects">Cancel</a></p>}
    </div>
  );
}

const icon = (d: ReactNode, className?: string, strokeWidth = 1.7) => (
  <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>
);

function ProviderIcon({ provider }: { provider: Provider }) {
  if (provider === "google")
    return (
      <svg viewBox="0 0 48 48" aria-hidden="true">
        <path fill="#FFC107" d="M43.611 20.083H42V20H24v8h11.303c-1.649 4.657-6.08 8-11.303 8-6.627 0-12-5.373-12-12s5.373-12 12-12c3.059 0 5.842 1.154 7.961 3.039l5.657-5.657C34.046 6.053 29.268 4 24 4 12.955 4 4 12.955 4 24s8.955 20 20 20 20-8.955 20-20c0-1.341-.138-2.65-.389-3.917z" />
        <path fill="#FF3D00" d="M6.306 14.691l6.571 4.819C14.655 15.108 18.961 12 24 12c3.059 0 5.842 1.154 7.961 3.039l5.657-5.657C34.046 6.053 29.268 4 24 4 16.318 4 9.656 8.337 6.306 14.691z" />
        <path fill="#4CAF50" d="M24 44c5.166 0 9.86-1.977 13.409-5.192l-6.19-5.238A11.91 11.91 0 0 1 24 36c-5.202 0-9.619-3.317-11.283-7.946l-6.522 5.025C9.505 39.556 16.227 44 24 44z" />
        <path fill="#1976D2" d="M43.611 20.083H42V20H24v8h11.303a12.04 12.04 0 0 1-4.087 5.571l.003-.002 6.19 5.238C36.971 39.205 44 34 44 24c0-1.341-.138-2.65-.389-3.917z" />
      </svg>
    );
  if (provider === "azure")
    return (
      <svg viewBox="0 0 21 21" aria-hidden="true">
        <rect x="1" y="1" width="9" height="9" fill="#f25022" />
        <rect x="11" y="1" width="9" height="9" fill="#7fba00" />
        <rect x="1" y="11" width="9" height="9" fill="#00a4ef" />
        <rect x="11" y="11" width="9" height="9" fill="#ffb900" />
      </svg>
    );
  return (
    <svg viewBox="0 0 122.8 122.8" aria-hidden="true">
      <path fill="#e01e5a" d="M25.8 77.6c0 7.1-5.8 12.9-12.9 12.9S0 84.7 0 77.6s5.8-12.9 12.9-12.9h12.9v12.9zm6.5 0c0-7.1 5.8-12.9 12.9-12.9s12.9 5.8 12.9 12.9v32.3c0 7.1-5.8 12.9-12.9 12.9s-12.9-5.8-12.9-12.9V77.6z" />
      <path fill="#36c5f0" d="M45.2 25.8c-7.1 0-12.9-5.8-12.9-12.9S38.1 0 45.2 0s12.9 5.8 12.9 12.9v12.9H45.2zm0 6.5c7.1 0 12.9 5.8 12.9 12.9s-5.8 12.9-12.9 12.9H12.9C5.8 58.1 0 52.3 0 45.2s5.8-12.9 12.9-12.9h32.3z" />
      <path fill="#2eb67d" d="M97 45.2c0-7.1 5.8-12.9 12.9-12.9s12.9 5.8 12.9 12.9-5.8 12.9-12.9 12.9H97V45.2zm-6.5 0c0 7.1-5.8 12.9-12.9 12.9s-12.9-5.8-12.9-12.9V12.9C64.7 5.8 70.5 0 77.6 0s12.9 5.8 12.9 12.9v32.3z" />
      <path fill="#ecb22e" d="M77.6 97c7.1 0 12.9 5.8 12.9 12.9s-5.8 12.9-12.9 12.9-12.9-5.8-12.9-12.9V97h12.9zm0-6.5c-7.1 0-12.9-5.8-12.9-12.9s5.8-12.9 12.9-12.9h32.3c7.1 0 12.9 5.8 12.9 12.9s-5.8 12.9-12.9 12.9H77.6z" />
    </svg>
  );
}
