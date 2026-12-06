"use client";
import { useState } from "react";
import { supabaseBrowser } from "@/lib/supabase/browser";

export function PasswordForm({ url, anonKey, email, next }: { url: string; anonKey: string; email: string; next: string }) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(e: React.FormEvent) {
    e.preventDefault();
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
    <div className="auth-card">
      <h1>Set a new password</h1>
      <p className="muted auth-sub">For {email}</p>
      <form onSubmit={submit} className="auth-form">
        <label>
          <span>New password</span>
          <input type="password" required minLength={8} autoComplete="new-password" placeholder="At least 8 characters" value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        {error && <p className="error">{error}</p>}
        <button disabled={busy}>{busy ? "One moment…" : "Save password"}</button>
      </form>
    </div>
  );
}
