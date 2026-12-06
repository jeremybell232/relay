"use client";
import { useEffect, useRef, useState } from "react";
import { supabaseBrowser } from "@/lib/supabase/browser";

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
  googleClientId?: string;
  googleCodeFlow?: boolean;
}) {
  const { url, anonKey, next, providers } = props;
  const [mode, setMode] = useState<Mode>(props.initialMode);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState(props.initialError || "");
  const [sent, setSent] = useState<string | null>(null); // a confirmation or reset email went out
  const supabase = () => supabaseBrowser(url, anonKey);
  const callback = (after = next) => `${location.origin}/auth/callback?next=${encodeURIComponent(after)}`;

  // relay's own Google button opens Google's sign-in window (see app/api/auth/google).
  // Google's script is loaded ahead, so the window opens on the click itself (browsers
  // block pop-ups that open later); until it's there, the button signs in the older way.
  const codeClient = useRef<{ requestCode(): void } | null>(null);
  useEffect(() => {
    if (!props.googleCodeFlow || !props.googleClientId || !providers.includes("google")) return;
    let gone = false;
    loadGoogleOAuth()
      .then((oauth2) => {
        if (gone) return;
        const state = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
        codeClient.current = oauth2.initCodeClient({
          client_id: props.googleClientId,
          scope: "openid email profile",
          ux_mode: "popup",
          state,
          callback: async (r: { code?: string; state?: string; error?: string }) => {
            if (r.error || !r.code || r.state !== state) {
              setBusy(null);
              if (r.error && r.error !== "access_denied") setError("Couldn't sign in with Google. Try again.");
              return;
            }
            setBusy("google");
            const res = await fetch("/api/auth/google", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: r.code }) });
            if (res.ok) return location.assign(next);
            setBusy(null);
            setError((await res.json().catch(() => ({}))).error || "Couldn't sign in with Google. Try again.");
          },
          error_callback: () => setBusy(null), // the window was closed
        });
      })
      .catch(() => {}); // blocked: the button signs in the older way
    return () => {
      gone = true;
    };
  }, [props.googleCodeFlow, props.googleClientId, providers, next]);

  async function oauth(provider: Provider) {
    if (provider === "google" && codeClient.current) {
      setError("");
      return codeClient.current.requestCode();
    }
    setBusy(provider);
    setError("");
    const { error } = await supabase().auth.signInWithOAuth({
      provider,
      // Microsoft only shares the address when asked for it.
      options: { redirectTo: callback(), ...(provider === "azure" ? { scopes: "email" } : {}) },
    });
    if (error) {
      setBusy(null);
      setError(error.message);
    } // otherwise the browser is on its way to the provider
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy("form");
    setError("");
    const auth = supabase().auth;
    if (mode === "signin") {
      const { error } = await auth.signInWithPassword({ email, password });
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
      const { data, error } = await auth.signUp({ email, password, options: { emailRedirectTo: callback() } });
      setBusy(null);
      if (error) return setError(error.message);
      if (data.session) return location.assign(next); // no confirmation needed
      return setSent(`We sent a link to ${email}. Open it to finish creating your account.`);
    }
    const { error } = await auth.resetPasswordForEmail(email, { redirectTo: callback(`/account/password?next=${encodeURIComponent(next)}`) });
    setBusy(null);
    if (error) return setError(error.message);
    setSent(`If ${email} has a relay account, we sent it a link to set a new password.`);
  }

  const switchTo = (m: Mode) => {
    setMode(m);
    setError("");
    setSent(null);
  };

  if (sent)
    return (
      <div className="auth-card">
        <h1>Check your email</h1>
        <p className="muted auth-sub">{sent}</p>
        <p className="muted auth-switch">
          <button type="button" className="link" onClick={() => switchTo("signin")}>Back to sign in</button>
        </p>
      </div>
    );

  const title = mode === "signup" ? "Create your relay account" : mode === "reset" ? "Reset your password" : "Sign in to relay";
  return (
    <div className="auth-card">
      <h1>{title}</h1>
      {mode !== "reset" && providers.length > 0 && (
        <>
          <div className="auth-providers">
            {providers.map((p) =>
              p === "google" && props.googleClientId && !props.googleCodeFlow ? (
                <GoogleButton
                  key={p}
                  clientId={props.googleClientId}
                  onToken={async (token, nonce) => {
                    setBusy("google");
                    setError("");
                    const { error } = await supabase().auth.signInWithIdToken({ provider: "google", token, nonce });
                    if (error) {
                      setBusy(null);
                      return setError(error.message);
                    }
                    location.assign(next);
                  }}
                  fallback={() => oauth("google")}
                />
              ) : (
                <button key={p} type="button" className="secondary provider" disabled={!!busy} onClick={() => oauth(p)}>
                  <ProviderIcon provider={p} />
                  {busy === p ? "Opening…" : `Continue with ${NAMES[p]}`}
                </button>
              ),
            )}
          </div>
          <div className="auth-or" role="separator">or</div>
        </>
      )}
      {mode === "reset" && <p className="muted auth-sub">We'll email you a link to set a new password.</p>}
      <form onSubmit={submit} className="auth-form">
        <label>
          <span>Email</span>
          <input type="email" required autoComplete="email" placeholder="you@company.com" value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        {mode !== "reset" && (
          <label>
            <span className="label-row">
              Password
              {mode === "signin" && (
                <button type="button" className="link" onClick={() => switchTo("reset")}>Forgot password?</button>
              )}
            </span>
            <input
              type="password"
              required
              minLength={mode === "signup" ? 8 : undefined}
              autoComplete={mode === "signup" ? "new-password" : "current-password"}
              placeholder={mode === "signup" ? "At least 8 characters" : ""}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
        )}
        {error && <p className="error">{error}</p>}
        <button disabled={!!busy}>
          {busy === "form" ? "One moment…" : mode === "signup" ? "Create account" : mode === "reset" ? "Email me a reset link" : "Sign in"}
        </button>
      </form>
      <p className="muted auth-switch">
        {mode === "signin" ? (
          <>
            No account yet? <button type="button" className="link" onClick={() => switchTo("signup")}>Create one</button>
          </>
        ) : (
          <>
            {mode === "signup" ? "Already have an account?" : "Remembered it?"}{" "}
            <button type="button" className="link" onClick={() => switchTo("signin")}>Sign in</button>
          </>
        )}
      </p>
    </div>
  );
}

// Google's own sign-in button (Google Identity Services). It signs in from this page,
// so Google's prompt names relayhandoff.design (or "relay", once the app's branding is
// verified) instead of the Supabase address the redirect flow shows. Google hands back
// an ID token, which Supabase checks. If Google's script doesn't load (blocked, offline),
// the usual redirect button stands in.
type GoogleId = {
  initialize(o: object): void;
  renderButton(el: HTMLElement, o: object): void;
};
type GoogleOAuth = { initCodeClient(o: Record<string, unknown>): { requestCode(): void } };
declare global {
  interface Window {
    google?: { accounts: { id: GoogleId; oauth2: GoogleOAuth } };
  }
}
let gsi: Promise<void> | null = null;
function loadGsi(): Promise<void> {
  if (window.google?.accounts) return Promise.resolve();
  return (gsi ??= new Promise((resolve, reject) => {
    const s = Object.assign(document.createElement("script"), { src: "https://accounts.google.com/gsi/client", async: true });
    s.onload = () => (window.google?.accounts ? resolve() : reject(new Error("no google")));
    s.onerror = () => {
      gsi = null;
      reject(new Error("blocked"));
    };
    document.head.append(s);
  }));
}
const loadGoogleOAuth = () => loadGsi().then(() => window.google!.accounts.oauth2);
const loadGoogle = () => loadGsi().then(() => window.google!.accounts.id);
async function makeNonce() {
  const raw = Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, "0")).join("");
  const hashed = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw))), (b) => b.toString(16).padStart(2, "0")).join("");
  return { raw, hashed }; // Google signs the hash into the token; Supabase is given the raw one to check it
}
// Google draws its button in an iframe, and swaps a first draft for the final one as it
// loads, which made the card jump and briefly show two buttons. It's drawn out of
// sight, over a look-alike placeholder that holds its place, and fades in once loaded.
function GoogleButton({ clientId, onToken, fallback }: { clientId: string; onToken: (token: string, nonce: string) => void; fallback: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  const handler = useRef(onToken);
  handler.current = onToken;
  useEffect(() => {
    let gone = false;
    // Ready once Google's iframe has loaded and settled; if it never does, the
    // placeholder stays and works as the usual redirect button.
    const watch = new MutationObserver(() => {
      const frame = box.current?.querySelector("iframe");
      if (!frame || frame.dataset.watched) return;
      frame.dataset.watched = "1";
      frame.addEventListener("load", () => setTimeout(() => !gone && setReady(true), 150), { once: true });
    });
    if (box.current) watch.observe(box.current, { childList: true, subtree: true });
    (async () => {
      try {
        const [gid, nonce] = await Promise.all([loadGoogle(), makeNonce()]);
        if (gone || !box.current) return;
        gid.initialize({
          client_id: clientId,
          nonce: nonce.hashed,
          ux_mode: "popup",
          use_fedcm_for_button: true,
          callback: (r: { credential: string }) => handler.current(r.credential, nonce.raw),
        });
        gid.renderButton(box.current, {
          type: "standard",
          theme: "outline",
          size: "large",
          text: "continue_with",
          shape: "rectangular",
          logo_alignment: "center",
          width: Math.min(400, Math.round(box.current.getBoundingClientRect().width)),
        });
      } catch {
        if (!gone) setFailed(true);
      }
    })();
    return () => {
      gone = true;
      watch.disconnect();
    };
  }, [clientId]);
  return (
    <div className="google-button">
      <button type="button" className={ready ? "secondary provider stand-in gone" : "secondary provider stand-in"} onClick={fallback} tabIndex={ready ? -1 : 0} aria-hidden={ready}>
        <ProviderIcon provider="google" />
        Continue with Google
      </button>
      {!failed && <div ref={box} className={ready ? "gis ready" : "gis"} aria-hidden={!ready} />}
    </div>
  );
}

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
