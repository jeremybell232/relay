"use client";
import { useActionState, useEffect, useMemo, useRef, useState } from "react";
import { Preview } from "@/components/project-preview";
import type { Thumb } from "@/lib/project-thumb";
import { ago } from "@/lib/ago";
import { connect, newProject, type ConnectResult } from "./actions";

type Project = { id: string; name: string; teamId: string; team: string; folder: string | null; updatedAt: string; thumb: Thumb | null };
type Team = { id: string; name: string };

const Icon = ({ d, size = 16 }: { d: string; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d={d} />
  </svg>
);

declare const chrome: any;

// Runs in the popup the toolbar opened. The token only ever goes to the page that
// opened it, and only if that page is on the website the user just allowed; or, for
// relay's browser extension, straight to the extension (externally_connectable in
// apps/extension/manifest.json lets this page message it, and only it).
//
// The projects look as they do on the projects page: cards, latest first, with search,
// and a first card that makes a new one.
export function ConnectForm({ origin, extension, projects: saved, teams, initial }: { origin: string; extension: boolean; projects: Project[]; teams: Team[]; initial: string | null }) {
  const [projects, setProjects] = useState(saved);
  const [picked, setPicked] = useState<string | null>(initial ?? saved[0]?.id ?? null);
  const [query, setQuery] = useState("");
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? projects.filter((p) => [p.name, p.team, p.folder].some((t) => t?.toLowerCase().includes(q))) : projects;
  }, [projects, query]);
  // New file: its card turns into a name field, and a team if you have several.
  const [naming, setNaming] = useState(!saved.length && !!teams.length);
  const [name, setName] = useState("");
  const [team, setTeam] = useState((teams.find((t) => t.id === saved.find((p) => p.id === (initial ?? saved[0]?.id))?.teamId) ?? teams[0])?.id ?? "");
  const [making, setMaking] = useState(false);
  const [makeError, setMakeError] = useState<string | null>(null);
  const make = async () => {
    const clean = name.replace(/\s+/g, " ").trim().slice(0, 120);
    if (!clean || making) return;
    setMaking(true);
    setMakeError(null);
    const made = await newProject(team, clean).catch(() => ({ ok: false as const, error: "Couldn't make the file. Try again." }));
    setMaking(false);
    if (!made.ok) return setMakeError(made.error);
    setProjects((all) => [{ id: made.id, name: clean, teamId: team, team: teams.find((t) => t.id === team)?.name ?? "", folder: null, updatedAt: new Date().toISOString(), thumb: null }, ...all]);
    setPicked(made.id);
    setName("");
    setNaming(false);
  };
  // The one you picked last time may be far down.
  const grid = useRef<HTMLDivElement>(null);
  useEffect(() => void grid.current?.querySelector(":checked")?.closest(".dash-card")?.scrollIntoView({ block: "nearest" }), []);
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
      <main className="shell" style={{ maxWidth: 440 }}>
        <p className="card" style={{ margin: 0 }}>{extension ? "Open this from the relay extension." : "Open this from the relay toolbar on your website."}</p>
      </main>
    );
  if (sendError) return <main className="shell"><p className="error">{sendError}</p></main>;
  if (result?.ok) return <main className="shell"><p className="muted">Connected. You can close this window.</p></main>;
  const host = new URL(origin).host;
  const many = new Set(projects.map((p) => p.teamId)).size > 1;
  const hidden = !!picked && !shown.some((p) => p.id === picked); // picked, but not in the search
  return (
    <form action={action} className="connect">
      <input type="hidden" name="origin" value={origin} />
      <input type="hidden" name="project" value={picked ?? ""} />
      <header className="connect-head">
        <div>
          <h1>Choose project</h1>
          <p>
            {extension ? "Your snapshots from the browser extension go here" : <>Snapshots of <b>{host}</b> go here</>}
          </p>
        </div>
        {projects.length > 0 && (
          <label className="dash-search">
            <Icon d="m21 21-4.34-4.34M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16Z" />
            <input value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === "Enter" && e.preventDefault()} placeholder="Search" aria-label="Search projects" />
          </label>
        )}
      </header>

      <div className="connect-body" ref={grid}>
        <div className="dash-grid" role="radiogroup" aria-label="Project">
          {!query.trim() &&
            (naming ? (
              // In place: the name where a card's name goes, the rest where its preview does.
              <div className="dash-card connect-new naming" onBlur={(e) => !name.trim() && projects.length > 0 && !e.currentTarget.contains(e.relatedTarget) && setNaming(false)}>
                <div className="dash-card-text">
                  <input
                    autoFocus
                    value={name}
                    maxLength={120}
                    placeholder="File name"
                    aria-label="File name"
                    onChange={(e) => setName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") (e.preventDefault(), make());
                      if (e.key === "Escape") (setNaming(false), setName(""));
                    }}
                  />
                </div>
                <div className="connect-new-area">
                  {teams.length > 1 && (
                    <select value={team} onChange={(e) => setTeam(e.target.value)} aria-label="Team">
                      {teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                    </select>
                  )}
                  <button type="button" disabled={!name.trim() || making} onClick={make}>{making ? "Creating…" : "Create"}</button>
                </div>
              </div>
            ) : teams.length ? (
              <button type="button" className="dash-card connect-new" onClick={() => setNaming(true)}>
                <span className="dash-card-text">
                  <span className="dash-card-name">New file</span>
                  <span className="dash-card-when">Start empty</span>
                </span>
                <span className="connect-new-area"><Icon d="M5 12h14M12 5v14" size={18} /></span>
              </button>
            ) : null)}
          {shown.map((p) => (
            <label key={p.id} className={`dash-card${picked === p.id && !naming ? " menu-open" : ""}`}>
              <input type="radio" checked={picked === p.id && !naming} onChange={() => (setPicked(p.id), setNaming(false))} />
              <div className="dash-card-text">
                <div className="dash-card-name">{p.name}</div>
                <div className="dash-card-when" suppressHydrationWarning>{[`Edited ${ago(p.updatedAt)}`, p.folder, many && p.team].filter(Boolean).join(" · ")}</div>
              </div>
              <Preview thumb={p.thumb} />
              {picked === p.id && !naming && <span className="connect-check"><Icon d="M20 6 9 17l-5-5" size={12} /></span>}
            </label>
          ))}
        </div>
        {!shown.length && (query.trim() || !teams.length) && (
          <p className="connect-empty">
            {query.trim() ? "No projects match your search." : <>You don't have a project you can add snapshots to yet. <a href="/projects" target="_blank">Create a team</a>, then click Connect in relay again.</>}
          </p>
        )}
      </div>

      <footer className="connect-foot">
        <p className="connect-error" role="alert">{makeError || (result && !result.ok ? result.error : "")}</p>
        <button type="button" onClick={cancel}>Cancel</button>
        <button className="primary" disabled={pending || !picked || hidden || naming}>{pending ? "Connecting…" : "Connect"}</button>
      </footer>
    </form>
  );
}
