"use client";
import { useActionState, useEffect, useState } from "react";
import { connect, type ConnectResult } from "./actions";

type Project = { id: string; name: string; team: string };

// Runs in the popup the toolbar opened. The token only ever goes to the page that
// opened it, and only if that page is on the website the user just allowed.
export function ConnectForm({ origin, projects, initial }: { origin: string; projects: Project[]; initial: string | null }) {
  const [result, action, pending] = useActionState<ConnectResult, FormData>(connect, null);
  const [opener, setOpener] = useState<boolean | null>(null);
  useEffect(() => setOpener(!!window.opener), []);

  useEffect(() => {
    if (!result?.ok || !window.opener) return;
    window.opener.postMessage({ type: "relay:connected", connection: result.connection }, result.origin);
    window.close();
  }, [result]);

  const cancel = () => {
    window.opener?.postMessage({ type: "relay:cancelled" }, origin);
    window.close();
  };

  if (opener === false)
    return (
      <div className="card">
        <p style={{ margin: 0 }}>Open this from the relay toolbar on your website.</p>
      </div>
    );
  if (result?.ok) return <p className="muted">Connected. You can close this window.</p>;
  const host = new URL(origin).host;
  return (
    <form action={action} className="card" style={{ display: "grid", gap: 16 }}>
      <input type="hidden" name="origin" value={origin} />
      <p style={{ margin: 0 }}>
        The relay toolbar on <strong>{host}</strong> will add snapshots of its pages to:
      </p>
      <div className="choices" role="radiogroup" aria-label="Project">
        {projects.map((p, i) => (
          <label key={p.id} className="choice">
            <input type="radio" name="project" value={p.id} defaultChecked={initial ? p.id === initial : i === 0} required />
            <span>
              <span className="name">{p.name}</span>
              <span className="muted"> · {p.team}</span>
            </span>
          </label>
        ))}
      </div>
      <p className="muted" style={{ margin: 0 }}>
        For the next 12 hours, from {host} only. Everyone on the project's team will see what you snap.
      </p>
      {result && !result.ok && <p className="error" style={{ margin: 0 }}>{result.error}</p>}
      <div className="row">
        <button disabled={pending}>{pending ? "Connecting…" : "Connect"}</button>
        <button type="button" className="secondary" onClick={cancel}>Cancel</button>
      </div>
    </form>
  );
}
