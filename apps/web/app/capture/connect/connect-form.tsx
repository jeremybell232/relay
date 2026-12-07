"use client";
import { useActionState, useEffect, useState } from "react";
import { Preview } from "@/components/project-preview";
import type { Thumb } from "@/lib/project-thumb";
import { connect, type ConnectResult } from "./actions";

type Project = { id: string; name: string; team: string; thumb: Thumb | null };

declare const chrome: any;

// Runs in the popup the toolbar opened. The token only ever goes to the page that
// opened it, and only if that page is on the website the user just allowed; or, for
// relay's browser extension, straight to the extension (externally_connectable in
// apps/extension/manifest.json lets this page message it, and only it).
export function ConnectForm({ origin, extension, projects, initial }: { origin: string; extension: boolean; projects: Project[]; initial: string | null }) {
  const [result, action, pending] = useActionState<ConnectResult, FormData>(connect, null);
  const [opener, setOpener] = useState<boolean | null>(null);
  const extId = extension ? new URL(origin).host : null;
  const [sendError, setSendError] = useState<string | null>(null);
  useEffect(() => setOpener(extension ? typeof chrome !== "undefined" && !!chrome.runtime?.sendMessage : !!window.opener), [extension]);

  useEffect(() => {
    if (!result?.ok) return;
    if (extId) {
      chrome.runtime.sendMessage(extId, { type: "relay:connected", connection: result.connection }, () => {
        if (chrome.runtime.lastError) setSendError("Couldn't reach the relay extension. Is it still installed?");
        else window.close();
      });
      return;
    }
    if (!window.opener) return;
    window.opener.postMessage({ type: "relay:connected", connection: result.connection }, result.origin);
    window.close();
  }, [result, extId]);

  const cancel = () => {
    if (extId) chrome.runtime?.sendMessage(extId, { type: "relay:cancelled" }, () => void chrome.runtime.lastError);
    else window.opener?.postMessage({ type: "relay:cancelled" }, origin);
    window.close();
  };

  if (opener === false)
    return (
      <div className="card">
        <p style={{ margin: 0 }}>{extension ? "Open this from the relay extension." : "Open this from the relay toolbar on your website."}</p>
      </div>
    );
  if (sendError) return <p className="error">{sendError}</p>;
  if (result?.ok) return <p className="muted">Connected. You can close this window.</p>;
  const host = new URL(origin).host;
  return (
    <form action={action} className="card" style={{ display: "grid", gap: 16 }}>
      <input type="hidden" name="origin" value={origin} />
      <p style={{ margin: 0 }}>
        {extension ? (
          <>
            The <strong>relay browser extension</strong> will add snapshots of the sites you use it on to:
          </>
        ) : (
          <>
            The relay toolbar on <strong>{host}</strong> will add snapshots of its pages to:
          </>
        )}
      </p>
      <div className="choices" role="radiogroup" aria-label="Project">
        {projects.map((p, i) => (
          <label key={p.id} className="choice with-thumb">
            <input type="radio" name="project" value={p.id} defaultChecked={initial ? p.id === initial : i === 0} required />
            <Preview thumb={p.thumb} />
            <span className="choice-text">
              <span className="name">{p.name}</span>
              <span className="muted">{p.team}</span>
            </span>
          </label>
        ))}
      </div>
      <p className="muted" style={{ margin: 0 }}>
        {extension ? "For the next 30 days, until you disconnect." : `For the next 12 hours, from ${host} only.`} Everyone on the project's team will see what
        you snap.
      </p>
      {result && !result.ok && <p className="error" style={{ margin: 0 }}>{result.error}</p>}
      <div className="row">
        <button disabled={pending}>{pending ? "Connecting…" : "Connect"}</button>
        <button type="button" className="secondary" onClick={cancel}>Cancel</button>
      </div>
    </form>
  );
}
