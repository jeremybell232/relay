"use client";
// The Account tab in Settings: your name, comment emails, password and signing out.
import { useState } from "react";
import { setCommentEmails, setMyName, signOut, signOutAll } from "@/app/projects/actions";

export type Account = { id: string; name: string; email: string; commentEmails: boolean };

export function AccountSettings({ account, others, onChange }: { account: Account; others: number; onChange: (a: Partial<Account>) => void }) {
  const [name, setName] = useState(account.name);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const saveName = async () => {
    const clean = name.trim();
    if (!clean || clean === account.name) return setName(account.name);
    setError(null);
    const done = await setMyName(clean).catch(() => null);
    if (!done) return (setError("Couldn't save your name. Try again."), setName(account.name));
    onChange({ name: done });
    setName(done);
    setSaved(true);
    setTimeout(() => setSaved(false), 1600);
  };
  const toggleEmails = async () => {
    const next = !account.commentEmails;
    setError(null);
    onChange({ commentEmails: next });
    if (!(await setCommentEmails(next).catch(() => false))) {
      onChange({ commentEmails: !next });
      setError("Couldn't change comment emails. Try again.");
    }
  };
  return (
    <>
      {error && <p className="share-error">{error}</p>}
      <div className="tset-rows">
        <div className="tset-row">
          <span>
            <label htmlFor="account-name" className="tset-label">Name</label>
            <span className="tset-desc">Shown on your comments, in emails and to your team.</span>
          </span>
          <span className="tset-field">
            <input id="account-name" className="tset-input" value={name} maxLength={60} autoComplete="name"
              onChange={(e) => setName(e.target.value)} onBlur={saveName}
              onKeyDown={(e) => {
                const input = e.currentTarget;
                if (e.key === "Enter") input.blur();
                if (e.key === "Escape") (e.stopPropagation(), setName(account.name), setTimeout(() => input.blur()));
              }} />
            {saved && <span className="tset-saved">Saved</span>}
          </span>
        </div>
        <div className="tset-row">
          <span className="tset-label">Email</span>
          <span className="tset-muted">{account.email}</span>
        </div>
        <div className="tset-row">
          <span>
            <span className="tset-label" id="account-emails">Comment emails</span>
            <span className="tset-desc">Get an email when someone tags you, comments on a file you made, or replies in or resolves a thread you're in.</span>
          </span>
          <button type="button" role="switch" className="switch" aria-checked={account.commentEmails} aria-labelledby="account-emails" onClick={toggleEmails} />
        </div>
        <div className="tset-row">
          <span className="tset-label">Password</span>
          <a className="tset-btn" href="/account/password?next=/projects?account">Change password</a>
        </div>
        <div className="tset-row">
          <span>
            <span className="tset-label">Sign out of relay</span>
            {others > 0 && <span className="tset-desc">You're signed in to {others + 1} accounts on this browser.</span>}
          </span>
          <form action={signOut} className="tset-btns">
            <button className="tset-btn">{others > 0 ? "Sign out of this account" : "Sign out"}</button>
            {others > 0 && <button className="tset-btn" formAction={signOutAll}>Sign out of all</button>}
          </form>
        </div>
      </div>
    </>
  );
}
