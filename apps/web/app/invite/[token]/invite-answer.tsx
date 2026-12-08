"use client";
import { useState } from "react";
import { acceptInvite, declineInvite } from "@/app/sharing/actions";

export function InviteAnswer({ inviteId, where }: { inviteId: string; where: string }) {
  const [busy, setBusy] = useState<"accept" | "decline" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [declined, setDeclined] = useState(false);
  const answer = async (yes: boolean) => {
    setBusy(yes ? "accept" : "decline");
    setError(null);
    const r = yes ? await acceptInvite(inviteId) : await declineInvite(inviteId);
    if (!r.ok) {
      setBusy(null);
      return setError(r.error);
    }
    if (yes) location.assign(where);
    else setDeclined(true);
  };
  if (declined)
    return (
      <p className="muted">
        Declined. <a href="/projects">Go to your projects</a>
      </p>
    );
  return (
    <>
      <div className="row" style={{ marginTop: 24 }}>
        <button onClick={() => answer(true)} disabled={!!busy}>{busy === "accept" ? "Joining…" : "Accept invite"}</button>
        <button className="secondary" onClick={() => answer(false)} disabled={!!busy}>Decline</button>
      </div>
      {error && <p className="error">{error}</p>}
    </>
  );
}
