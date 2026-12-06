"use client";
import { useState } from "react";
import { supabaseBrowser } from "@/lib/supabase/browser";

// Email sign-in: Supabase sends a link that comes back to /auth/callback.
export function LoginForm({ url, anonKey, next }: { url: string; anonKey: string; next: string }) {
  const [email, setEmail] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [message, setMessage] = useState("");
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setState("sending");
    const { error } = await supabaseBrowser(url, anonKey).auth.signInWithOtp({
      email,
      options: { emailRedirectTo: `${location.origin}/auth/callback?next=${encodeURIComponent(next)}` },
    });
    if (error) {
      setState("error");
      setMessage(error.message);
    } else setState("sent");
  }
  if (state === "sent") return <p className="muted">Check {email} for a sign-in link.</p>;
  return (
    <form onSubmit={submit} className="row">
      <input type="email" required placeholder="you@company.com" value={email} onChange={(e) => setEmail(e.target.value)} style={{ flex: 1 }} aria-label="Email" />
      <button disabled={state === "sending"}>{state === "sending" ? "Sending…" : "Email me a link"}</button>
      {state === "error" && <p className="error">{message}</p>}
    </form>
  );
}
