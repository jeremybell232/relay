"use client";
import { useEffect, useState } from "react";
import { canOpen, requestAccess } from "@/app/sharing/actions";
import { addAccount, switchAccount } from "@/app/projects/actions";
import { InviteAnswer } from "@/app/invite/[token]/invite-answer";
import { reloadOnSwitch } from "@/lib/account-tabs";

type Props = {
  projectId: string; email: string; asked: boolean;
  invite: { id: string; by: string; what: string } | null; // you've been invited already
  others: { id: string; email: string }[]; // also signed in on this browser
};

// A file you can't open: ask for access, accept an invite you already have, or use
// another account. Opens the file by itself once you can.
export function NoAccess({ projectId, email, asked, invite, others }: Props) {
  const [sent, setSent] = useState(asked);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => reloadOnSwitch(), []);
  useEffect(() => {
    const look = async () => !document.hidden && (await canOpen(projectId).catch(() => false)) && location.reload();
    const every = setInterval(look, 15_000);
    document.addEventListener("visibilitychange", look);
    return () => (clearInterval(every), document.removeEventListener("visibilitychange", look));
  }, [projectId]);

  const ask = async () => {
    setBusy(true);
    setError(null);
    const r = await requestAccess(projectId).catch(() => ({ ok: false as const, error: "Couldn't send your request. Try again." }));
    setBusy(false);
    if (r.ok) setSent(true);
    else setError(r.error);
  };
  const leaveFor = async (where: Promise<string>) => {
    setBusy(true);
    try {
      const to = await where;
      location.assign(to === "/projects" ? `/p/${projectId}` : `${to}${to.includes("?") ? "&" : "?"}next=${encodeURIComponent(`/p/${projectId}`)}`);
    } catch {
      setBusy(false);
      setError("Couldn't switch accounts. Try again.");
    }
  };

  return (
    <main className="shell no-access">
      {invite ? (
        <>
          <h1>{invite.by} invited you to {invite.what}</h1>
          <p className="muted">Accept to open this file.</p>
          <InviteAnswer inviteId={invite.id} where={`/p/${projectId}`} />
        </>
      ) : sent ? (
        <div role="status">
          <h1>Request sent</h1>
          <p className="muted">You'll get an email if you're given access, and this page will open the file.</p>
          <div className="row"><a className="no-access-btn secondary" href="/projects">Go to your projects</a></div>
        </div>
      ) : (
        <>
          <h1>You don't have access to this file</h1>
          <p className="muted">You can ask the people who manage it, who will see your name and email. If the file was deleted, you won't hear back.</p>
          <div className="row">
            <button onClick={ask} disabled={busy}>{busy ? "Sending…" : "Request access"}</button>
            <a className="no-access-btn secondary" href="/projects">Go to your projects</a>
          </div>
        </>
      )}
      {error && <p className="error">{error}</p>}
      <div className="no-access-who">
        <p className="muted">You're signed in as {email}</p>
        {others.map((a) => (
          <button key={a.id} className="link" disabled={busy} onClick={() => leaveFor(switchAccount(a.id))}>Switch to {a.email}</button>
        ))}
        <button className="link" disabled={busy} onClick={() => leaveFor(addAccount())}>Use another account</button>
      </div>
    </main>
  );
}
