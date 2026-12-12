"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Preview } from "@/components/project-preview";
import { MembersDialog, SettingsHead, ShareDialog, TeamSettings, prefetchTeam, type SettingsTab } from "@/components/sharing";
import { AccountSettings, type Account } from "@/components/account-settings";
import { announceAccount, reloadOnSwitch } from "@/lib/account-tabs";
import { acceptInvite, declineInvite } from "@/app/sharing/actions";
import type { Thumb } from "@/lib/project-thumb";
import { avatarColor } from "@/lib/avatar-color";
import { addAccount, createProject, createTeam, deleteFileForever, duplicateFile, renameFile, restoreFile, switchAccount, trashFile } from "./actions";

export type Role = "owner" | "admin" | "editor" | "commenter";
export type DashTeam = { id: string; name: string; role: Role };
export type DashProject = {
  id: string; name: string; teamId: string; team: string; updatedAt: string; deletedAt: string | null; thumb: Thumb | null;
  role: Role; // in this file: the more able of team and file role
  shared: boolean; // shared with you on its own (you're not on its team)
};
export type DashInvite = { id: string; role: Role; team: string; file: string | null; by: string | null };

// Small line icons (Lucide's shapes), drawn at 16px.
const I = {
  search: <path d="m21 21-4.34-4.34M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16Z" />,
  clock: <path d="M12 6v6l4 2M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Z" />,
  users: <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm13 10v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" />,
  files: <path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z" />,
  plus: <path d="M5 12h14M12 5v14" />,
  list: <path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" />,
  chevron: <path d="m6 9 6 6 6-6" />,
  trash: <path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />,
  share: <path d="M16 5.5 8.5 10m0 4 7.5 4.5M18 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM6 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm12 7a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z" />,
  inbox: <path d="M22 12h-6l-2 3h-4l-2-3H2m3.45-6.89L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11Z" />,
  user: <path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z" />,
  minus: <path d="M5 12h14" />,
  check: <path d="M20 6 9 17l-5-5" />,
  settings: <><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" /><circle cx="12" cy="12" r="3" /></>,
  puzzle: <path d="M15.39 4.39a1 1 0 0 0 1.68-.474 2.5 2.5 0 1 1 3.014 3.015 1 1 0 0 0-.474 1.68l1.683 1.682a2.414 2.414 0 0 1 0 3.414L19.61 15.39a1 1 0 0 1-1.68-.474 2.5 2.5 0 1 0-3.014 3.015 1 1 0 0 1 .474 1.68l-1.683 1.682a2.414 2.414 0 0 1-3.414 0L8.61 19.61a1 1 0 0 0-1.68.474 2.5 2.5 0 1 1-3.014-3.015 1 1 0 0 0 .474-1.68l-1.683-1.682a2.414 2.414 0 0 1 0-3.414L4.39 8.61a1 1 0 0 1 1.68.474 2.5 2.5 0 1 0 3.014-3.015 1 1 0 0 1-.474-1.68l1.683-1.682a2.414 2.414 0 0 1 3.414 0z" />,
};
const Icon = ({ name, size = 16 }: { name: keyof typeof I; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    {I[name]}
  </svg>
);

// The trash empties itself 30 days after a file went in (supabase/migrations/*_trash_purge.sql,
// nightly), so a file can outlast its 30th day by up to a day.
const TRASH_DAYS = 30;
const leftOf = (iso: string) => {
  const days = Math.ceil(TRASH_DAYS - (Date.now() - Date.parse(iso)) / 86400e3);
  return days > 1 ? `${days} days left` : "deleted within a day";
};

const ago = (iso: string) => {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
  if (s < 60) return "just now";
  if (s < 3600) return rtf.format(-Math.floor(s / 60), "minute");
  if (s < 86400) return rtf.format(-Math.floor(s / 3600), "hour");
  if (s < 86400 * 30) return rtf.format(-Math.floor(s / 86400), "day");
  if (s < 86400 * 365) return rtf.format(-Math.floor(s / (86400 * 30)), "month");
  return rtf.format(-Math.floor(s / (86400 * 365)), "year");
};

const ROLE_NAME: Record<string, string> = { owner: "Owner", admin: "Admin", editor: "Editor", commenter: "Viewer" };

export function Dashboard({ user, others, teams, projects, invites }: { user: Account; others: { id: string; email: string; name: string }[]; teams: DashTeam[]; projects: DashProject[]; invites: DashInvite[] }) {
  const [sharing, setSharing] = useState<string | null>(null); // a file's id
  const [members, setMembers] = useState<string | null>(null); // a team's id
  // The sidebar shows one team at a time; which one is remembered on this device.
  const [picked, setPicked] = useState<string | null>(null);
  const pickTeam = (id: string) => (setPicked(id), localStorage.setItem("relay:team", id));
  useEffect(() => setPicked((p) => p ?? localStorage.getItem("relay:team")), []);
  const [addingTeam, setAddingTeam] = useState(false);
  const teamPick = useRef<HTMLDetailsElement>(null);
  const [account, setAccount] = useState<Account>(user);
  const [tab, setTab] = useState<SettingsTab>("members");
  // Switching to another account, or going to sign in to one more.
  const [switching, setSwitching] = useState(false);
  const leaveFor = async (where: Promise<string>) => {
    setSwitching(true);
    try {
      location.assign(await where);
    } catch {
      setSwitching(false);
      say("Couldn't switch accounts. Try again.");
    }
  };
  // Tells this browser's other relay tabs who's signed in now, so they reload as them.
  useEffect(() => announceAccount(user.id), [user.id]);
  useEffect(() => reloadOnSwitch(), []);
  const closeMenus = () => document.querySelectorAll<HTMLDetailsElement>(".dash-side details[open]").forEach((d) => (d.open = false));
  // The sidebar's menus close when you click elsewhere or press Escape.
  useEffect(() => {
    const away = (e: PointerEvent) => document.querySelectorAll<HTMLDetailsElement>(".dash-side details[open]").forEach((d) => !d.contains(e.target as Node) && (d.open = false));
    const esc = (e: KeyboardEvent) => e.key === "Escape" && closeMenus();
    addEventListener("pointerdown", away);
    addEventListener("keydown", esc);
    return () => (removeEventListener("pointerdown", away), removeEventListener("keydown", esc));
  }, []);
  const addTeam = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const id = await createTeam(new FormData(e.currentTarget));
    closeMenus();
    if (!id) return;
    router.refresh();
    pickTeam(id);
    setView(id);
    history.replaceState(null, "", `/projects?team=${id}`);
  };
  const [answered, setAnswered] = useState<string[]>([]);
  const [view, setView] = useState<string>("recents"); // "recents" or a team id
  const [query, setQuery] = useState("");
  const [layout, setLayout] = useState<"grid" | "list">("grid");
  const search = useRef<HTMLInputElement>(null);
  const [creating, setCreating] = useState(false);
  const router = useRouter();
  // Right-click on a file: a menu at the pointer.
  const [menu, setMenu] = useState<{ x: number; y: number; p: DashProject } | null>(null);
  const [toast, setToast] = useState<{ text: string; undo?: () => void } | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const say = (text: string, undo?: () => void) => {
    clearTimeout(toastTimer.current);
    setToast({ text, undo });
    toastTimer.current = setTimeout(() => setToast(null), 6000);
  };
  const roleIn = (teamId: string) => teams.find((t) => t.id === teamId)?.role;
  // Duplicating and deleting are the team's: someone a file was shared with can't.
  const answer = async (i: DashInvite, yes: boolean) => {
    setAnswered((a) => [...a, i.id]);
    const r = yes ? await acceptInvite(i.id) : await declineInvite(i.id);
    if (!r.ok) {
      setAnswered((a) => a.filter((x) => x !== i.id));
      return say(r.error);
    }
    if (yes && r.value && "projectId" in (r.value as any)) return location.assign(`/p/${(r.value as any).projectId}`);
    router.refresh();
    say(yes ? `Joined ${i.file ? `“${i.file}”` : `the ${i.team} team`}` : "Invite declined");
  };
  const canPurge = (p: DashProject) => roleIn(p.teamId) === "owner" || roleIn(p.teamId) === "admin";
  const teamEditor = (p: DashProject) => ["owner", "admin", "editor"].includes(roleIn(p.teamId) || "");
  // A click selects a file; a double click opens it. Still links, so Enter, a ⌘-click or
  // middle click (new tab) and, on a touch screen, a tap open it as usual.
  const [selected, setSelected] = useState<string | null>(null);
  useEffect(() => {
    if (!selected) return;
    const away = (e: PointerEvent) => (e.target as Element).closest?.(".dash-card, a.dash-row") || setSelected(null);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setSelected(null);
    addEventListener("pointerdown", away);
    addEventListener("keydown", esc);
    return () => (removeEventListener("pointerdown", away), removeEventListener("keydown", esc));
  }, [selected]);
  const fileClicks = (p: DashProject) => ({
    draggable: false,
    onClick: (e: React.MouseEvent) => {
      const touch = (e.nativeEvent as PointerEvent).pointerType === "touch";
      if (e.detail === 0 || touch || e.metaKey || e.ctrlKey || e.shiftKey) return;
      e.preventDefault();
      if (renaming !== p.id) setSelected(p.id);
    },
    onDoubleClick: () => {
      if (p.deletedAt || renaming === p.id) return;
      location.assign(`/p/${p.id}`);
    },
  });
  const openMenu = (e: React.MouseEvent, p: DashProject) => {
    e.preventDefault();
    setMenu({ x: Math.min(e.clientX, innerWidth - 220), y: Math.min(e.clientY, innerHeight - 200), p });
  };
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    addEventListener("pointerdown", close);
    addEventListener("keydown", onKey);
    addEventListener("scroll", close, true);
    addEventListener("blur", close);
    return () => {
      removeEventListener("pointerdown", close);
      removeEventListener("keydown", onKey);
      removeEventListener("scroll", close, true);
      removeEventListener("blur", close);
    };
  }, [menu]);
  const run = async (done: string, call: () => Promise<{ ok: boolean; error?: string }>, undo?: () => void) => {
    setMenu(null);
    const r = await call();
    if (!r.ok) return say(r.error || "Something went wrong");
    router.refresh();
    say(done, undo);
  };
  // Rename: the file's name becomes a text field on its card (or row).
  const [renaming, setRenaming] = useState<string | null>(null);
  const [names, setNames] = useState<Record<string, string>>({}); // shown at once, before the refresh
  const nameOf = (p: DashProject) => names[p.id] ?? p.name;
  const rename = async (p: DashProject, value: string) => {
    setRenaming(null);
    const name = value.replace(/\s+/g, " ").trim();
    if (!name || name === nameOf(p)) return;
    setNames((n) => ({ ...n, [p.id]: name }));
    const r = await renameFile(p.id, name);
    if (!r.ok) {
      setNames((n) => ({ ...n, [p.id]: p.name }));
      return say(r.error || "Couldn't rename it");
    }
    router.refresh();
  };
  // A plain function (not a component), so the field isn't remade while you type.
  const nameField = (p: DashProject) => (
    <input
      className="dash-rename"
      defaultValue={nameOf(p)}
      maxLength={120}
      aria-label="File name"
      autoFocus
      onFocus={(e) => e.currentTarget.select()}
      onClick={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (e.key === "Enter") rename(p, e.currentTarget.value);
        if (e.key === "Escape") setRenaming(null);
      }}
      onBlur={(e) => rename(p, e.currentTarget.value)}
    />
  );
  const duplicate = (p: DashProject) => run(`Duplicated “${p.name}”`, () => duplicateFile(p.id));
  const remove = (p: DashProject) =>
    run(`Moved “${p.name}” to the trash`, () => trashFile(p.id), () => run(`Restored “${p.name}”`, () => restoreFile(p.id)));
  const restore = (p: DashProject) => run(`Restored “${p.name}”`, () => restoreFile(p.id));
  const removeForever = (p: DashProject) => {
    setMenu(null);
    if (!confirm(`Delete “${p.name}” for good?\n\nIts snapshots, pages and annotations are deleted too. This can't be undone.`)) return;
    run(`Deleted “${p.name}”`, () => deleteFileForever(p.id));
  };
  // Opened with a full page load, like a card: the canvas page expects a fresh one.
  const newFile = async (org: string) => {
    setCreating(true);
    const form = new FormData();
    form.set("org", org);
    form.set("name", "Untitled");
    try {
      const id = await createProject(form);
      if (id) return location.assign(`/p/${id}`);
    } catch {}
    setCreating(false);
  };

  // The view lives in the address (?team=…), so reloading or sharing keeps it; the
  // grid/list choice is remembered on this device.
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const team = params.get("team");
    if (team && teams.some((t) => t.id === team)) (setView(team), setPicked(team));
    if (params.has("trash")) setView("trash");
    if (params.has("shared")) setView("shared");
    const settings = params.get("settings");
    if (settings && teams.some((t) => t.id === settings)) (setView("settings"), setPicked(settings));
    if (params.has("account")) (setView("settings"), setTab("account"));
    if (localStorage.getItem("relay:dash-layout") === "list") setLayout("list");
  }, [teams]);
  const go = (v: string) => {
    setView(v);
    if (teams.some((t) => t.id === v)) pickTeam(v);
    history.replaceState(null, "", v === "recents" ? "/projects" : v === "trash" ? "/projects?trash" : v === "shared" ? "/projects?shared" : `/projects?team=${v}`);
  };
  // A team's settings page (members, name, file access), for the team in the sidebar.
  const openSettings = (id: string) => {
    pickTeam(id);
    setTab("members");
    setView("settings");
    history.replaceState(null, "", `/projects?settings=${id}`);
  };
  // Your own settings: a tab there too, and behind your name in the sidebar.
  const openAccount = () => {
    setTab("account");
    setView("settings");
    history.replaceState(null, "", "/projects?account");
  };
  const pickLayout = (l: "grid" | "list") => {
    setLayout(l);
    localStorage.setItem("relay:dash-layout", l);
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        search.current?.focus();
        search.current?.select();
      }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);

  const team = teams.find((t) => t.id === view);
  // The team in the sidebar: the one you're looking at, else the last one you picked here.
  const current = teams.find((t) => t.id === picked) ?? teams[0] ?? null;
  const inTrash = view === "trash";
  const inShared = view === "shared";
  const inSettings = view === "settings";
  const inAccount = inSettings && tab === "account";
  const anyShared = projects.some((p) => p.shared && !p.deletedAt);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return projects
      .filter((p) => (inTrash ? !!p.deletedAt : !p.deletedAt))
      .filter((p) => (!inShared || p.shared) && (!team || p.teamId === team.id) && (!q || p.name.toLowerCase().includes(q) || p.team.toLowerCase().includes(q)))
      .sort((a, b) => (inTrash ? Date.parse(b.deletedAt!) - Date.parse(a.deletedAt!) : 0));
  }, [projects, team, query, inTrash, inShared]);
  // New files go to the team you're looking at, or in Recents your first team you can edit in.
  const target = inTrash || inShared ? null : team ? (team.role !== "commenter" ? team : null) : [current, ...teams].find((t) => t && t.role !== "commenter");
  // Warm the team's settings once the page is idle, so opening Settings is instant.
  useEffect(() => {
    if (!current) return;
    const id = current.id;
    const t = setTimeout(() => prefetchTeam(id), 1200);
    return () => clearTimeout(t);
  }, [current?.id]);
  const title = query.trim() ? `Results for “${query.trim()}”` : inTrash ? "Trash" : inShared ? "Shared with me" : team ? team.name : "Recents";
  const when = (p: DashProject) => (p.deletedAt ? `Deleted ${ago(p.deletedAt)} · ${leftOf(p.deletedAt)}` : `Edited ${ago(p.updatedAt)}`);

  return (
    <div className="dash">
      <aside className="dash-side">
        <details className={`dash-account${inAccount ? " on" : ""}`}>
          <summary>
            <span className="dash-avatar" style={{ background: avatarColor(account.email || account.name) }}>{account.name.slice(0, 1).toUpperCase()}</span>
            <span className="dash-account-name">{account.name}</span>
            <Icon name="chevron" size={14} />
          </summary>
          <div className="dash-menu dash-accounts">
            {[account, ...others].map((a, i) => (
              <button key={a.id} className="dash-account-row" aria-current={i === 0 || undefined} disabled={switching} onClick={() => (i === 0 ? closeMenus() : leaveFor(switchAccount(a.id)))}>
                <span className="dash-avatar" style={{ background: avatarColor(a.email || a.name) }}>{a.name.slice(0, 1).toUpperCase()}</span>
                <span className="dash-account-who">
                  <span>{a.name}</span>
                  <span>{a.email}</span>
                </span>
                {i === 0 && <Icon name="check" size={14} />}
              </button>
            ))}
            {others.length < 5 && (
              <button className="dash-menu-sep" disabled={switching} onClick={() => leaveFor(addAccount())}>
                <span className="dash-menu-check"><Icon name="plus" size={14} /></span>
                <span className="dash-menu-label">Add account</span>
              </button>
            )}
            <button onClick={() => (closeMenus(), openAccount())}>
              <span className="dash-menu-check"><Icon name="settings" size={14} /></span>
              <span className="dash-menu-label">Account settings</span>
            </button>
          </div>
        </details>

        <label className="dash-search">
          <Icon name="search" />
          <input ref={search} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search" aria-label="Search projects" />
          <kbd>⌘F</kbd>
        </label>

        <nav className="dash-nav">
          <button className={view === "recents" ? "on" : ""} onClick={() => go("recents")}>
            <Icon name="clock" /> Recents
          </button>
          {anyShared && (
            <button className={inShared ? "on" : ""} onClick={() => go("shared")}>
              <Icon name="inbox" /> Shared with me
            </button>
          )}
        </nav>

        {/* One team at a time: pick it here, like the account menu, or make a new one. */}
        <div className="dash-team">
          <details className="dash-teampick" ref={teamPick} onToggle={(e) => !e.currentTarget.open && setAddingTeam(false)}>
            <summary>
              <Icon name="users" />
              <span className="dash-account-name">{current ? current.name : "Make a team"}</span>
              <Icon name="chevron" size={14} />
            </summary>
            <div className="dash-menu" role="menu">
              {teams.map((t) => (
                <button key={t.id} role="menuitemradio" aria-checked={t.id === current?.id} onClick={() => (closeMenus(), inSettings && !inAccount ? openSettings(t.id) : go(t.id))}>
                  <span className="dash-menu-check">{t.id === current?.id && <Icon name="check" size={14} />}</span>
                  <span className="dash-menu-label">{t.name}</span>
                  <span className="dash-menu-hint">{ROLE_NAME[t.role] ?? t.role}</span>
                </button>
              ))}
              {addingTeam ? (
                <form className="dash-menu-form" onSubmit={addTeam}>
                  <input name="name" placeholder="Team name" required aria-label="Team name" autoFocus autoComplete="off" />
                  <button>Create</button>
                </form>
              ) : (
                <button className={teams.length ? "dash-menu-sep" : ""} onClick={() => setAddingTeam(true)}>
                  <span className="dash-menu-check"><Icon name="plus" size={14} /></span>
                  <span className="dash-menu-label">New team</span>
                </button>
              )}
            </div>
          </details>
          {current && (
            <nav className="dash-nav">
              <button className={view === current.id ? "on" : ""} onClick={() => go(current.id)}>
                <Icon name="files" /> Files
              </button>
              <button className={inSettings && !inAccount ? "on" : ""} onPointerEnter={() => prefetchTeam(current.id)} onFocus={() => prefetchTeam(current.id)} onClick={() => openSettings(current.id)}>
                <Icon name="settings" /> Settings
              </button>
            </nav>
          )}
        </div>

        {!!teams.length && (
          <nav className="dash-nav dash-trash">
            <button className={inTrash ? "on" : ""} onClick={() => go("trash")}>
              <Icon name="trash" /> Trash
            </button>
          </nav>
        )}

        <a className="dash-tip" href="https://chromewebstore.google.com/detail/hminfifaglcghcbgfkobbpibpkelnfne" target="_blank" rel="noopener">
          <Icon name="puzzle" /> Get the Chrome extension
        </a>
      </aside>

      <main className="dash-main">
        {inAccount || (inSettings && current) ? (
          <div className="tset">
            <SettingsHead team={current?.name} tab={tab} onTab={(t) => {
              if (t === "account" || !current) return openAccount();
              setTab(t);
              history.replaceState(null, "", `/projects?settings=${current.id}`);
            }} />
            {inAccount || !current ? (
              <div className="tset-body">
                <AccountSettings account={account} others={others.length} onChange={(a) => setAccount((was) => ({ ...was, ...a }))} />
              </div>
            ) : (
              <TeamSettings key={current.id} orgId={current.id} teamName={current.name} tab={tab as "members" | "settings"} onChanged={() => router.refresh()} />
            )}
          </div>
        ) : (<>
        <header className="dash-head">
          <h1>{title}</h1>
          <div className="dash-actions">
            {target && (
              <button className="dash-new" disabled={creating} onClick={() => newFile(target.id)}>
                <Icon name="plus" /> New file
              </button>
            )}
            <div className="dash-toggle" role="group" aria-label="Layout">
              <button className={layout === "grid" ? "on" : ""} onClick={() => pickLayout("grid")} aria-label="Grid" aria-pressed={layout === "grid"}>
                <Icon name="files" />
              </button>
              <button className={layout === "list" ? "on" : ""} onClick={() => pickLayout("list")} aria-label="List" aria-pressed={layout === "list"}>
                <Icon name="list" />
              </button>
            </div>
          </div>
        </header>
        {invites.filter((i) => !answered.includes(i.id)).map((i) => (
          <div className="dash-invite" key={i.id}>
            <span className="dash-invite-text">
              <strong>{i.by || "Someone"}</strong> invited you to {i.file ? <strong>“{i.file}”</strong> : <>the <strong>{i.team}</strong> team</>}
              <span className="dash-invite-role"> · {i.role === "owner" ? "owner" : i.role === "admin" ? "admin" : i.role === "editor" ? "can edit" : "can view"}</span>
            </span>
            <button className="dash-invite-no" onClick={() => answer(i, false)}>Decline</button>
            <button className="dash-invite-yes" onClick={() => answer(i, true)}>Accept</button>
          </div>
        ))}
        {inTrash && !!shown.length && <p className="dash-note">Files in the trash are deleted for good 30 days after they're moved here.</p>}

        {!teams.length && !anyShared ? (
          <div className="dash-empty">
            <h2>Create your first team</h2>
            <p>Projects live in a team. You can invite people to it later.</p>
            <form onSubmit={addTeam}>
              <input name="name" placeholder="Team name" required aria-label="Team name" />
              <button className="dash-new">Create team</button>
            </form>
          </div>
        ) : !shown.length ? (
          <div className="dash-empty">
            <p>{query.trim() ? "No files match your search." : inShared ? "Nothing is shared with you yet." : inTrash ? "The trash is empty. Files you delete wait here for 30 days before they're deleted for good." : "No files yet."}</p>
          </div>
        ) : layout === "grid" ? (
          <div className="dash-grid">
            {shown.map((p) => (
              <a key={p.id} href={inTrash ? undefined : `/p/${p.id}`} className={`dash-card${menu?.p.id === p.id || selected === p.id ? " menu-open" : ""}${inTrash ? " trashed" : ""}`} {...fileClicks(p)} onContextMenu={(e) => openMenu(e, p)}>
                <div className="dash-card-text">
                  {renaming === p.id ? nameField(p) : <div className="dash-card-name">{nameOf(p)}</div>}
                  <div className="dash-card-when" suppressHydrationWarning>
                    {when(p)}
                    {!team && teams.length > 1 ? ` · ${p.team}` : ""}
                  </div>
                </div>
                <Preview thumb={p.thumb} />
              </a>
            ))}
          </div>
        ) : (
          <div className="dash-list" role="table">
            <div className="dash-row dash-row-head" role="row">
              <span role="columnheader">Name</span>
              <span role="columnheader">Team</span>
              <span role="columnheader">{inTrash ? "Deleted" : "Edited"}</span>
            </div>
            {shown.map((p) => (
              <a key={p.id} href={inTrash ? undefined : `/p/${p.id}`} className={`dash-row${menu?.p.id === p.id || selected === p.id ? " menu-open" : ""}${inTrash ? " trashed" : ""}`} role="row" {...fileClicks(p)} onContextMenu={(e) => openMenu(e, p)}>
                <span className="dash-row-name" role="cell">
                  <Preview thumb={p.thumb} />
                  {renaming === p.id ? nameField(p) : nameOf(p)}
                </span>
                <span role="cell">{p.team}</span>
                <span role="cell" suppressHydrationWarning>{p.deletedAt ? `${ago(p.deletedAt)} · ${leftOf(p.deletedAt)}` : ago(p.updatedAt)}</span>
              </a>
            ))}
          </div>
        )}
        </>)}
      </main>

      {menu && (
        <div className="dash-ctx" role="menu" style={{ left: menu.x, top: menu.y }} onPointerDown={(e) => e.stopPropagation()} onContextMenu={(e) => e.preventDefault()}>
          {menu.p.deletedAt ? (
            <>
              <button role="menuitem" disabled={roleIn(menu.p.teamId) === "commenter"} onClick={() => restore(menu.p)}>
                Restore
              </button>
              <hr />
              <button role="menuitem" className="danger" disabled={!canPurge(menu.p)} title={!canPurge(menu.p) ? "Only the team's owners and admins can" : undefined} onClick={() => removeForever(menu.p)}>
                Delete for good
              </button>
            </>
          ) : (
            <>
              <button role="menuitem" onClick={() => location.assign(`/p/${menu.p.id}`)}>
                Open
              </button>
              <button role="menuitem" onClick={() => (window.open(`/p/${menu.p.id}`, "_blank", "noopener"), setMenu(null))}>
                Open in new tab
              </button>
              <hr />
              <button role="menuitem" onClick={() => (setSharing(menu.p.id), setMenu(null))}>
                Share…
              </button>
              <hr />
              <button role="menuitem" disabled={menu.p.role === "commenter"} onClick={() => (setRenaming(menu.p.id), setMenu(null))}>
                Rename
              </button>
              <button role="menuitem" disabled={!teamEditor(menu.p)} onClick={() => duplicate(menu.p)}>
                Duplicate
              </button>
              <button role="menuitem" className="danger" disabled={!teamEditor(menu.p)} onClick={() => remove(menu.p)}>
                Delete
              </button>
            </>
          )}
        </div>
      )}

      {sharing && <ShareDialog projectId={sharing} onClose={() => setSharing(null)} onLeft={() => (setSharing(null), router.refresh())} />}
      {members && <MembersDialog orgId={members} onClose={() => (setMembers(null), router.refresh())} />}

      {toast && (
        <div className="dash-toast" role="status">
          <span>{toast.text}</span>
          {toast.undo && (
            <button onClick={() => (setToast(null), toast.undo!())}>Undo</button>
          )}
        </div>
      )}
    </div>
  );
}
