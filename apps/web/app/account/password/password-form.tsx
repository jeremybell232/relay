"use client";
import { useRef, useState } from "react";
import { supabaseBrowser } from "@/lib/supabase/browser";
import { icon, PasswordField } from "@/app/login/password-field";

export function PasswordForm({ url, anonKey, email, next }: { url: string; anonKey: string; email: string; next: string }) {
  const [password, setPassword] = useState("");
  const [wrong, setWrong] = useState<string>();
  const field = useRef<HTMLInputElement>(null);
  const problem = (v: string) => (!v ? "Choose a password." : v.length < 8 ? "Use at least 8 characters." : undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setWrong(problem(password));
    if (problem(password)) return field.current?.focus();
    setBusy(true);
    setError("");
    const { error } = await supabaseBrowser(url, anonKey).auth.updateUser({ password });
    if (error) {
      setBusy(false);
      return setError(error.message);
    }
    location.assign(next);
  }
  return (
    <div>
      <p className="tag"><b>[</b> Reset password <b>]</b></p>
      <h1>Set a new password</h1>
      <p className="lede">For {email}</p>
      <form onSubmit={submit} noValidate>
        <input type="email" name="email" autoComplete="username" value={email} readOnly hidden />
        <div className="field">
          <label htmlFor="password">New password</label>
          <PasswordField
            ref={field} fresh value={password} problem={wrong}
            onChange={(v) => { setPassword(v); if (wrong) setWrong(problem(v)); }}
            onBlur={() => password && setWrong(problem(password))}
          />
        </div>
        <p className="error" role="alert">{error}</p>
        <button className="btn btn-primary" disabled={busy}>
          {busy ? <><span className="spinner" aria-hidden="true" />Saving…</> : <>Save password{icon(<><path d="M5 12h14" /><path d="m13 6 6 6-6 6" /></>, "arrow", 2)}</>}
        </button>
      </form>
    </div>
  );
}
