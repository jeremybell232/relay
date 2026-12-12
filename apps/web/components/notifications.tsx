"use client";
// The bell beside your name on the projects page: new comments, replies, tags, resolved
// threads, people accepting your invites, and what's waiting for an answer: invites to
// you, and people asking for access to your files.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { answerRequest } from "@/app/sharing/actions";
import { snackbar } from "./snackbar";
import { avatarColor } from "@/lib/avatar-color";

type Item = {
  id: string; kind: "comment" | "reply" | "tag" | "resolved" | "joined" | "granted"; at: string; unread: boolean; actorId: string; name: string; color: string;
  teamId: string; team: string; projectId: string | null; file: string | null; threadId: string | null; yours: boolean; role: string | null;
};
type Request = { id: string; at: string; name: string; email: string; color: string; projectId: string; file: string; teamId: string };
export type BellInvite = { id: string; role: string; team: string; file: string | null; by: string | null };
type Tab = "all" | "requests" | "unread";

// "now", "5m", "3h", "2d", then "Sep 16".
const short = (iso: string) => {
  const d = new Date(iso);
  const s = (Date.now() - d.getTime()) / 1000;
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d`;
  return d.toLocaleDateString("en", { month: "short", day: "numeric", ...(d.getFullYear() !== new Date().getFullYear() ? { year: "numeric" } : {}) });
};
const ROLE: Record<string, string> = { owner: "Owner", admin: "Admin", editor: "Can edit", commenter: "Can view" };

const alone = (i: Item) => i.kind === "joined" || i.kind === "granted"; // never grouped
const isTalk = (i: Item) => i.kind === "comment" || i.kind === "reply" || i.kind === "tag";
// One row for the same person's comments on a file, one after another on the same day.
function group(items: Item[]): Item[][] {
  const out: Item[][] = [];
  for (const i of items) {
    const last = out.at(-1)?.[0];
    if (last && !alone(i) && !alone(last) && isTalk(last) === isTalk(i) && last.actorId === i.actorId && last.projectId === i.projectId && new Date(last.at).toDateString() === new Date(i.at).toDateString()) out.at(-1)!.push(i);
    else out.push([i]);
  }
  return out;
}
function what(g: Item[]) {
  const [i] = g;
  if (i.kind === "joined") return i.file ? ROLE[i.role || ""] || "Joined" : "Joined";
  if (i.kind === "granted") return "Gave you access";
  if (i.kind === "resolved") return g.length > 1 ? `Resolved ${g.length} comments` : `Resolved ${i.yours ? "your" : "a"} comment`;
  if (g.length > 1) return `${g.length} comments${g.some((x) => x.kind === "tag") ? ", tagged you" : ""}`;
  return i.kind === "tag" ? "Tagged you" : i.kind === "reply" ? "Replied" : "Commented";
}

const Svg = ({ size = 16, children }: { size?: number; children: React.ReactNode }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden>{children}</svg>
);
const BUBBLE = <path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z" />;
const CHECK = <path d="M20 6 9 17l-5-5" />;

export function Notifications({ invites, onAnswer, onTeam, onSettings }: { invites: BellInvite[]; onAnswer: (i: BellInvite, yes: boolean) => void; onTeam: (id: string) => void; onSettings: () => void }) {
  const [items, setItems] = useState<Item[] | null>(null);
  const [requests, setRequests] = useState<Request[]>([]);
  const [failed, setFailed] = useState(false);
  const [tab, setTab] = useState<Tab>("all");
  const [team, setTeam] = useState<string | null>(null); // null: every team's
  const [, tick] = useState(0);
  const box = useRef<HTMLDetailsElement>(null);
  const saving = useRef(0);

  const load = useCallback(async () => {
    try {
      const before = saving.current;
      const r = await fetch("/api/notifications", { cache: "no-store" });
      if (!r.ok) throw new Error();
      const { items, requests } = await r.json();
      if (saving.current === before) (setItems(items), setRequests(requests)); // else what you've done since is newer
      setFailed(false);
    } catch {
      setFailed(true);
    }
    tick((n) => n + 1);
  }, []);
  // Now, every minute while you're looking, and when you come back to this tab.
  useEffect(() => {
    load();
    const back = () => !document.hidden && load();
    const every = setInterval(back, 60_000);
    document.addEventListener("visibilitychange", back);
    addEventListener("pageshow", back);
    return () => (clearInterval(every), document.removeEventListener("visibilitychange", back), removeEventListener("pageshow", back));
  }, [load]);

  const read = async (ids: string[] | null) => {
    setItems((all) => all && all.map((i) => (!ids || ids.includes(i.id) ? { ...i, unread: false } : i)));
    saving.current++;
    const ok = await fetch("/api/notifications", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(ids ? { ids } : { all: true }), keepalive: true }).then((r) => r.ok, () => false);
    if (!ok) load();
  };
  const answer = async (r: Request, yes: boolean) => {
    setRequests((all) => all.filter((x) => x.id !== r.id));
    saving.current++;
    const done = await answerRequest(r.id, yes).catch(() => ({ ok: false as const, error: "Couldn't answer that request. Try again." }));
    snackbar(done.ok ? (yes ? `${r.name} can now edit “${r.file}”` : "Request declined") : done.error);
    if (!done.ok) load();
  };
  const close = () => box.current && (box.current.open = false);

  const teams = useMemo(() => [...new Map((items || []).map((i) => [i.teamId, i.team]))], [items]);
  const teamId = teams.some(([id]) => id === team) ? team : null;
  const here = (items || []).filter((i) => !teamId || i.teamId === teamId);
  const rows = tab === "requests" ? [] : group(tab === "unread" ? here.filter((i) => i.unread) : here);
  const anyUnread = (items || []).some((i) => i.unread);
  const shownInvites = teamId ? [] : invites; // you aren't on those teams yet
  const shownRequests = requests.filter((r) => !teamId || r.teamId === teamId);
  const isEmpty = !rows.length && !shownInvites.length && !shownRequests.length;
  const hasNew = anyUnread || invites.length > 0 || requests.length > 0;
  const title = teamId ? teams.find(([id]) => id === teamId)![1] : "All notifications";

  return (
    <details className="bell" ref={box} onToggle={(e) => e.target === e.currentTarget && e.currentTarget.open && load()}>
      <summary aria-label={hasNew ? "Notifications, some unread" : "Notifications"}>
        <Svg><path d="M10.27 21a2 2 0 0 0 3.46 0M3.26 15.33A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.67C19.41 13.96 18 12.5 18 8A6 6 0 0 0 6 8c0 4.5-1.41 5.96-2.74 7.33" /></Svg>
        {hasNew && <span className="bell-dot" />}
      </summary>
      <div className="bell-pop">
        <header className="bell-head">
          {teams.length > 1 ? (
            <details className="bell-pick">
              <summary><span>{title}</span><Svg size={14}><path d="m6 9 6 6 6-6" /></Svg></summary>
              <div className="dash-menu">
                {[[null, "All notifications"] as const, ...teams].map(([id, name]) => (
                  <button key={id ?? ""} aria-pressed={id === teamId} onClick={(e) => (setTeam(id), (e.currentTarget.closest("details")!.open = false))}>
                    <span className="dash-menu-check">{id === teamId && <Svg size={14}>{CHECK}</Svg>}</span>
                    <span className="dash-menu-label">{name}</span>
                  </button>
                ))}
              </div>
            </details>
          ) : (
            <span className="bell-title">All notifications</span>
          )}
          <button className="bell-btn" title="Mark all as read" aria-label="Mark all as read" disabled={!anyUnread} onClick={() => read(null)}><Svg><path d="M18 6 7 17l-5-5M22 10l-7.5 7.5L13 16" /></Svg></button>
          <button className="bell-btn" title="Notification settings" aria-label="Notification settings" onClick={() => (close(), onSettings())}>
            <Svg><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" /><circle cx="12" cy="12" r="3" /></Svg>
          </button>
        </header>
        <div className="bell-tabs">
          {([["all", "All"], ["requests", "Requests"], ["unread", "Unread"]] as const).map(([id, label]) => (
            <button key={id} aria-pressed={tab === id} onClick={() => setTab(id)}>{label}</button>
          ))}
        </div>
        <div className="bell-list">
          {shownInvites.map((i) => (
            <div className="bell-row unread" key={i.id}>
              <span className="bell-face" style={{ background: avatarColor(i.by || i.team) }}>{(i.by || i.team).slice(0, 1).toUpperCase()}</span>
              <span className="bell-what">
                <strong>{i.by || "Someone"}</strong>
                <span>Invited you · {i.file || i.team}</span>
                <span className="bell-answer">
                  <button onClick={() => onAnswer(i, true)}>Accept</button>
                  <button onClick={() => onAnswer(i, false)}>Decline</button>
                </span>
              </span>
              <span className="bell-dot" aria-label="Unread" />
            </div>
          ))}
          {shownRequests.map((r) => (
            <div className="bell-row unread" key={r.id}>
              <span className="bell-face" style={{ background: r.color }}>{r.name.slice(0, 1).toUpperCase()}</span>
              <span className="bell-what">
                <strong title={r.email}>{r.name}</strong>
                <span>Wants access · {r.file}</span>
                <span className="bell-email">{r.email}</span>
                <span className="bell-answer">
                  <button onClick={() => answer(r, true)}>Give access</button>
                  <button onClick={() => answer(r, false)}>Decline</button>
                </span>
              </span>
              <time dateTime={r.at} title={new Date(r.at).toLocaleString()}>{short(r.at)}</time>
              <span className="bell-dot" aria-label="Unread" />
            </div>
          ))}
          {rows.map((g) => {
            const [i] = g;
            const isUnread = g.some((x) => x.unread);
            const inside = (
              <>
                <span className="bell-face" style={{ background: i.color }}>
                  {i.name.slice(0, 1).toUpperCase()}
                  <i><Svg size={12}>{isTalk(i) ? BUBBLE : CHECK}</Svg></i>
                </span>
                <span className="bell-what">
                  <strong>{i.name}</strong>
                  <span>{what(g)} · {i.file || i.team}</span>
                </span>
                <time dateTime={i.at} title={new Date(i.at).toLocaleString()}>{short(i.at)}</time>
                {isUnread && <span className="bell-dot" aria-label="Unread" />}
              </>
            );
            const seen = () => isUnread && read(g.filter((x) => x.unread).map((x) => x.id));
            // To the oldest one you haven't read, else the newest.
            const to = g.filter((x) => x.unread).at(-1) || i;
            return i.projectId ? (
              <a key={i.id} className={`bell-row${isUnread ? " unread" : ""}`} href={`/p/${i.projectId}${to.threadId ? `#comment=${encodeURIComponent(to.threadId)}` : ""}`} onClick={seen}>{inside}</a>
            ) : (
              <button key={i.id} className={`bell-row${isUnread ? " unread" : ""}`} onClick={() => (seen(), close(), onTeam(i.teamId))}>{inside}</button>
            );
          })}
          {isEmpty && (
            <p className="bell-none">
              {!items ? (failed ? "Couldn't load your notifications." : "") : tab === "requests" ? "No requests waiting" : tab === "unread" ? "You're all caught up" : "Comments, replies and tags will show up here"}
            </p>
          )}
        </div>
      </div>
    </details>
  );
}
