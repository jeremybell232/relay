"use client";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Preview } from "@/components/project-preview";
import { Dialog, MembersDialog, SettingsHead, ShareDialog, TeamSettings, prefetchTeam, type SettingsTab } from "@/components/sharing";
import { AccountSettings, type Account } from "@/components/account-settings";
import { Notifications } from "@/components/notifications";
import { announceAccount, reloadOnSwitch } from "@/lib/account-tabs";
import { acceptInvite, declineInvite } from "@/app/sharing/actions";
import type { Thumb } from "@/lib/project-thumb";
import { ago } from "@/lib/ago";
import { avatarColor } from "@/lib/avatar-color";
import { addAccount, createFolder, createProject, createTeam, deleteFileForever, deleteFolder, duplicateFile, hideFile, moveFile, moveFolder, pinFile, renameFile, renameFolder, restoreFile, switchAccount, trashFile } from "./actions";

export type Role = "owner" | "admin" | "editor" | "commenter";
export type DashTeam = { id: string; name: string; role: Role };
export type DashProject = {
  id: string; name: string; teamId: string; team: string; updatedAt: string; deletedAt: string | null; thumb: Thumb | null;
  role: Role; // in this file: the more able of team and file role
  shared: boolean; // shared with you on its own (you're not on its team)
  folderId: string | null; // null: at the top of its team's files
};
export type DashFolder = { id: string; name: string; teamId: string; parentId: string | null; createdAt: string };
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
  file: <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7ZM14 2v4a2 2 0 0 0 2 2h4" />,
  folder: <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />,
  x: <path d="M18 6 6 18M6 6l12 12" />,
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

// A folder, filled in, with a line along its front.
const FolderGlyph = ({ size = 20 }: { size?: number }) => (
  <svg className="dash-folder-glyph" width={size} height={size} viewBox="0 0 20 20" aria-hidden>
    <path d="M1 5a2.5 2.5 0 0 1 2.5-2.5h3.6c.6 0 1.2.2 1.6.6l1.5 1.3c.3.2.6.4 1 .4h5.3A2.5 2.5 0 0 1 19 7.3V15a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 1 15Z" fill="currentColor" />
    <path d="M4.5 14.2h11" stroke="#fff" strokeWidth="1.2" strokeLinecap="round" />
  </svg>
);

// The trash empties itself 30 days after a file went in (supabase/migrations/*_trash_purge.sql,
// nightly), so a file can outlast its 30th day by up to a day.
const TRASH_DAYS = 30;
const leftOf = (iso: string) => {
  const days = Math.ceil(TRASH_DAYS - (Date.now() - Date.parse(iso)) / 86400e3);
  return days > 1 ? `${days} days left` : "deleted within a day";
};

const ROLE_NAME: Record<string, string> = { owner: "Owner", admin: "Admin", editor: "Editor", commenter: "Viewer" };

export function Dashboard({ user, others, teams, projects: saved, folders: savedFolders, pins: savedPins, invites }: { user: Account; others: { id: string; email: string; name: string }[]; teams: DashTeam[]; projects: DashProject[]; folders: DashFolder[]; pins: string[]; invites: DashInvite[] }) {
  const router = useRouter();
  // Moving, deleting and restoring show at once, before the server answers: what changed
  // about a file or folder, by its id, laid over what the server last sent.
  type Change = { folderId?: string | null; deletedAt?: string | null; gone?: boolean };
  const [changes, setChanges] = useState<Record<string, Change>>({});
  const saving = useRef<Record<string, number>>({}); // how many changes to each are on their way
  // Fresh data takes over, except for what's still being saved (deleting a second file
  // mustn't be undone for a moment by the answer to the first).
  useEffect(() => setChanges((c) => Object.fromEntries(Object.entries(c).filter(([id]) => saving.current[id]))), [saved, savedFolders]);
  const change = async <R extends { ok: boolean; error?: string }>(what: Record<string, Change>, call: () => Promise<R>): Promise<R | { ok: false; error: string }> => {
    const ids = Object.keys(what);
    setChanges((c) => ({ ...c, ...Object.fromEntries(ids.map((id) => [id, { ...c[id], ...what[id] }])) }));
    for (const id of ids) saving.current[id] = (saving.current[id] || 0) + 1;
    const r = await call().catch(() => ({ ok: false as const, error: "Couldn't reach relay. Try again." }));
    for (const id of ids) saving.current[id]--;
    if (!r.ok) setChanges((c) => Object.fromEntries(Object.entries(c).filter(([id]) => !ids.includes(id)))); // back as it was
    router.refresh();
    return r;
  };
  const projects = useMemo(
    () => saved.filter((p) => !changes[p.id]?.gone).map((p) => {
      const { folderId = p.folderId, deletedAt = p.deletedAt } = changes[p.id] ?? {};
      return { ...p, folderId, deletedAt };
    }),
    [saved, changes],
  );
  const folders = useMemo(() => savedFolders.filter((f) => !changes[f.id]?.gone).map((f) => ({ ...f, parentId: changes[f.id]?.folderId !== undefined ? changes[f.id].folderId! : f.parentId })), [savedFolders, changes]);
  const [pins, setPins] = useState(savedPins);
  useEffect(() => setPins(savedPins), [savedPins]);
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
  const closeMenus = () => document.querySelectorAll<HTMLDetailsElement>(".dash-side details[open], .dash-create[open]").forEach((d) => (d.open = false));
  // The sidebar's menus close when you click elsewhere or press Escape.
  useEffect(() => {
    const away = (e: PointerEvent) => document.querySelectorAll<HTMLDetailsElement>(".dash-side details[open], .dash-create[open]").forEach((d) => !d.contains(e.target as Node) && (d.open = false));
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
  const [folder, setFolder] = useState<string | null>(null); // the folder you're in, in a team's files
  const [query, setQuery] = useState("");
  const [layout, setLayout] = useState<"grid" | "list">("grid");
  const search = useRef<HTMLInputElement>(null);
  const [creating, setCreating] = useState(false);
  // Right-click on a file or a folder: a menu at the pointer, kept on the page. `side`
  // is for a file in the sidebar.
  type Menu = { x: number; y: number; side?: boolean } & ({ p: DashProject; f?: undefined } | { f: DashFolder; p?: undefined });
  const [menu, setMenu] = useState<Menu | null>(null);
  const menuEl = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = menuEl.current;
    if (!el || !menu) return;
    el.style.left = `${Math.max(8, Math.min(menu.x, innerWidth - el.offsetWidth - 8))}px`;
    el.style.top = `${Math.max(8, Math.min(menu.y, innerHeight - el.offsetHeight - 8))}px`;
  }, [menu]);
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
    const away = (e: PointerEvent) => (e.target as Element).closest?.(".dash-card, .dash-folder, a.dash-row") || setSelected(null);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setSelected(null);
    addEventListener("pointerdown", away);
    addEventListener("keydown", esc);
    return () => (removeEventListener("pointerdown", away), removeEventListener("keydown", esc));
  }, [selected]);
  const fileClicks = (p: DashProject) => ({
    ...dragProps(p),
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
  const openMenu = (e: React.MouseEvent, p: DashProject, side = false) => {
    e.preventDefault();
    setMenu({ x: e.clientX, y: e.clientY, p, side });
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
  type Named = DashProject | DashFolder;
  const isFolder = (p: Named): p is DashFolder => "parentId" in p;
  const nameOf = (p: Named) => names[p.id] ?? p.name;
  const rename = async (p: Named, value: string) => {
    setRenaming(null);
    const name = value.replace(/\s+/g, " ").trim();
    if (!name || name === nameOf(p)) return;
    setNames((n) => ({ ...n, [p.id]: name }));
    const r = await (isFolder(p) ? renameFolder(p.id, name) : renameFile(p.id, name));
    if (!r.ok) {
      setNames((n) => ({ ...n, [p.id]: p.name }));
      return say(r.error || "Couldn't rename it");
    }
    router.refresh();
  };
  // A plain function (not a component), so the field isn't remade while you type.
  const nameField = (p: Named) => (
    <input
      className="dash-rename"
      defaultValue={nameOf(p)}
      maxLength={isFolder(p) ? 80 : 120}
      aria-label={isFolder(p) ? "Folder name" : "File name"}
      autoFocus
      onFocus={(e) => e.currentTarget.select()}
      onClick={(e) => (e.preventDefault(), e.stopPropagation())}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === "Enter") rename(p, e.currentTarget.value);
        if (e.key === "Escape") setRenaming(null);
      }}
      onBlur={(e) => rename(p, e.currentTarget.value)}
    />
  );
  const duplicate = (p: DashProject) => run(`Duplicated “${p.name}”`, () => duplicateFile(p.id));
  // These say it's done right away, and say so if it turns out it couldn't be.
  const now = async (done: string, what: Record<string, Change>, call: () => Promise<{ ok: boolean; error?: string }>, undo?: () => void) => {
    setMenu(null);
    setSelected(null);
    say(done, undo);
    const r = await change(what, call);
    if (!r.ok) say(r.error || "Something went wrong");
  };
  const restore = (p: DashProject) => now(`Restored “${nameOf(p)}”`, { [p.id]: { deletedAt: null } }, () => restoreFile(p.id));
  const remove = (p: DashProject) =>
    now(`Moved “${nameOf(p)}” to the trash`, { [p.id]: { deletedAt: new Date().toISOString() } }, () => trashFile(p.id), () => restore(p));
  // A file shared with you: off this page, though you can still open it.
  const hide = (p: DashProject) =>
    now(`Removed “${nameOf(p)}” from view`, { [p.id]: { gone: true } }, () => hideFile(p.id, true), () => now(`“${nameOf(p)}” is back`, { [p.id]: { gone: false } }, () => hideFile(p.id, false)));
  const removeForever = (p: DashProject) => {
    setMenu(null);
    if (!confirm(`Delete “${nameOf(p)}” for good?\n\nIts snapshots, pages and annotations are deleted too. This can't be undone.`)) return;
    now(`Deleted “${nameOf(p)}”`, { [p.id]: { gone: true } }, () => deleteFileForever(p.id));
  };
  // Opened with a full page load, like a card: the canvas page expects a fresh one.
  const newFile = async (org: string) => {
    closeMenus();
    setCreating(true);
    const form = new FormData();
    form.set("org", org);
    form.set("name", "Untitled");
    if (here) form.set("folder", here.id);
    try {
      const id = await createProject(form);
      if (id) return location.assign(`/p/${id}`);
    } catch {}
    setCreating(false);
    say("Couldn't make a file. Try again.");
  };
  // A new folder goes where you are, named on the spot.
  const newFolder = async (org: string) => {
    closeMenus();
    setCreating(true);
    const r = await createFolder(org, here?.id ?? null, "Untitled folder");
    setCreating(false);
    if (!r.ok) return say(r.error);
    setQuery("");
    if (view !== org) openFolder(org, null); // from Recents: show the team's files, where it is
    router.refresh();
    setRenaming(r.value);
  };

  // ---- Folders and pins
  const folderIn = (id: string | null) => (id ? folders.find((f) => f.id === id) ?? null : null);
  const here = view === folderIn(folder)?.teamId ? folderIn(folder) : null;
  // The folders from the top down to this one, itself included.
  const pathTo = (f: DashFolder | null) => {
    const path: DashFolder[] = [];
    for (let at = f; at && !path.includes(at); at = folderIn(at.parentId)) path.unshift(at);
    return path;
  };
  const canOrganize = (teamId: string) => ["owner", "admin", "editor"].includes(roleIn(teamId) || "");
  // Where a file or folder can go, as an indented list: not into itself.
  const placesFor = (item: Named) => {
    const out: { f: DashFolder; depth: number }[] = [];
    const walk = (parent: string | null, depth: number) => {
      for (const f of folders)
        if (f.teamId === item.teamId && f.parentId === parent && f.id !== item.id && !out.some((o) => o.f.id === f.id)) (out.push({ f, depth }), walk(f.id, depth + 1));
    };
    walk(null, 0);
    return out;
  };
  const [moving, setMoving] = useState<Named | null>(null); // the Move dialog's file or folder
  const whereIs = (item: Named) => (isFolder(item) ? item.parentId : item.folderId);
  const move = async (item: Named, to: string | null) => {
    setMenu(null);
    const from = whereIs(item);
    if (from === to || item.id === to) return;
    const put = (where: string | null) => change({ [item.id]: { folderId: where } }, () => (isFolder(item) ? moveFolder(item.id, where) : moveFile(item.id, where)));
    say(`Moved “${nameOf(item)}” to ${to ? `“${nameOf(folderIn(to)!)}”` : "Files"}`, async () => {
      const back = await put(from);
      if (!back.ok) say(back.error || "Couldn't move it back");
    });
    const r = await put(to);
    if (!r.ok) say(r.error || "Couldn't move it");
  };
  const removeFolder = (f: DashFolder) => {
    setMenu(null);
    const full = projects.some((p) => p.folderId === f.id && !p.deletedAt) || folders.some((x) => x.parentId === f.id);
    const up = folderIn(f.parentId);
    const place = up ? `“${nameOf(up)}”` : "Files";
    if (full && !confirm(`Delete the folder “${nameOf(f)}”?\n\nWhat's in it isn't deleted. It moves to ${place}.`)) return;
    const inIt = [...projects.filter((p) => p.folderId === f.id), ...folders.filter((x) => x.parentId === f.id)];
    now(
      full ? `Deleted “${nameOf(f)}”. What was in it is in ${place}` : `Deleted “${nameOf(f)}”`,
      { [f.id]: { gone: true }, ...Object.fromEntries(inIt.map((x) => [x.id, { folderId: f.parentId }])) },
      () => deleteFolder(f.id),
    );
  };
  const pin = async (p: DashProject, on: boolean) => {
    setMenu(null);
    const was = pins;
    setPins(on ? [...pins.filter((id) => id !== p.id), p.id] : pins.filter((id) => id !== p.id));
    const r = await pinFile(p.id, on);
    if (!r.ok) return setPins(was), say(r.error);
    router.refresh();
  };
  const pinned = pins.map((id) => projects.find((p) => p.id === id)).filter((p): p is DashProject => !!p && !p.deletedAt);
  // What a folder's card shows: its latest files, then its folders, three at most; and
  // when anything in it, however deep, was last edited.
  const inside = (f: DashFolder) => {
    const files = projects.filter((p) => p.folderId === f.id && !p.deletedAt);
    const subs = folders.filter((x) => x.parentId === f.id);
    let last = f.createdAt;
    const deep = (id: string, seen: string[]) => {
      for (const p of projects) if (p.folderId === id && !p.deletedAt && Date.parse(p.updatedAt) > Date.parse(last)) last = p.updatedAt;
      for (const x of folders) if (x.parentId === id && !seen.includes(x.id)) deep(x.id, [...seen, x.id]);
    };
    deep(f.id, [f.id]);
    return { slots: [...files, ...subs].slice(0, 3), last };
  };

  // Drag a file or a folder onto a folder (or a step of the path at the top) to move it.
  const [dragged, setDragged] = useState<Named | null>(null);
  const [over, setOver] = useState<string | null>(null); // a folder's id, or "top"
  const dragProps = (item: Named) => ({
    draggable: canOrganize(item.teamId) && renaming !== item.id && !inTrash,
    onDragStart: (e: React.DragEvent) => {
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", nameOf(item));
      setSelected(item.id);
      setDragged(item);
    },
    onDragEnd: () => (setDragged(null), setOver(null)),
  });
  const dropProps = (teamId: string, to: DashFolder | null) => {
    const ok = !!dragged && dragged.teamId === teamId && dragged.id !== to?.id && whereIs(dragged) !== (to?.id ?? null) && !pathTo(to).some((f) => f.id === dragged.id);
    const key = to?.id ?? "top";
    return {
      "data-over": (ok && over === key) || undefined,
      onDragOver: (e: React.DragEvent) => ok && (e.preventDefault(), over !== key && setOver(key)),
      onDragLeave: (e: React.DragEvent) => (e.currentTarget as Element).contains(e.relatedTarget as Node | null) || setOver((o) => (o === key ? null : o)),
      onDrop: (e: React.DragEvent) => {
        if (!ok) return;
        e.preventDefault();
        const item = dragged!;
        setDragged(null);
        setOver(null);
        move(item, to?.id ?? null);
      },
    };
  };
  const folderUrl = (teamId: string, id: string | null) => `/projects?team=${teamId}${id ? `&folder=${id}` : ""}`;
  // Into a folder (or back to the team's files): the browser's Back leaves it again.
  const openFolder = (teamId: string, id: string | null) => {
    setQuery("");
    setSelected(null);
    setView(teamId);
    pickTeam(teamId);
    setFolder(id);
    history.pushState(null, "", folderUrl(teamId, id));
  };
  // Like a file: a click selects it, a double click (or Enter, or a tap) opens it.
  const folderProps = (f: DashFolder) => ({
    href: folderUrl(f.teamId, f.id),
    onClick: (e: React.MouseEvent) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey) return;
      e.preventDefault();
      if (renaming === f.id) return;
      if (e.detail === 0 || (e.nativeEvent as PointerEvent).pointerType === "touch") openFolder(f.teamId, f.id);
      else setSelected(f.id);
    },
    onDoubleClick: () => renaming !== f.id && openFolder(f.teamId, f.id),
    onContextMenu: (e: React.MouseEvent) => (e.preventDefault(), setMenu({ x: e.clientX, y: e.clientY, f })),
    ...dragProps(f),
    ...dropProps(f.teamId, f),
  });

  // The view lives in the address (?team=…), so reloading or sharing keeps it; the
  // grid/list choice is remembered on this device.
  useEffect(() => {
    const read = () => {
      const params = new URLSearchParams(location.search);
      const team = params.get("team");
      setFolder(params.get("folder"));
      if (team && teams.some((t) => t.id === team)) (setView(team), setPicked(team));
      else if (![...params.keys()].length) setView("recents");
      if (params.has("trash")) setView("trash");
      if (params.has("shared")) setView("shared");
      const settings = params.get("settings");
      if (settings && teams.some((t) => t.id === settings)) (setView("settings"), setPicked(settings));
      if (params.has("account")) (setView("settings"), setTab("account"));
    };
    read();
    if (localStorage.getItem("relay:dash-layout") === "list") setLayout("list");
    addEventListener("popstate", read);
    return () => removeEventListener("popstate", read);
  }, [teams]);
  const go = (v: string) => {
    setView(v);
    setFolder(null);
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
      .filter((p) => (!inShared || p.shared) && (!team || p.teamId === team.id) && (!q || p.name.toLowerCase().includes(q) || p.team.toLowerCase().includes(q)) && (!team || q || p.folderId === (here?.id ?? null)))
      .sort((a, b) => (inTrash ? Date.parse(b.deletedAt!) - Date.parse(a.deletedAt!) : 0));
  }, [projects, team, query, inTrash, inShared, here?.id]);
  // Folders: where you are in a team's files, or the ones a search finds.
  const shownFolders = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (inTrash || inShared || (!team && !q)) return [];
    return folders.filter((f) => (!team || f.teamId === team.id) && (q ? f.name.toLowerCase().includes(q) : f.parentId === (here?.id ?? null)));
  }, [folders, team, query, inTrash, inShared, here?.id]);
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
        <div className="dash-top">
        <details className="dash-account">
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
        <Notifications invites={invites.filter((i) => !answered.includes(i.id))} onAnswer={(i, yes) => answer(i as DashInvite, yes)} onTeam={(id) => teams.some((t) => t.id === id) && openSettings(id)} onSettings={openAccount} />
        </div>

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
              <button className={inSettings ? "on" : ""} onPointerEnter={() => prefetchTeam(current.id)} onFocus={() => prefetchTeam(current.id)} onClick={() => openSettings(current.id)}>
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

        {!!pinned.length && (
          <nav className="dash-nav dash-pins" aria-label="Pinned files">
            <h2>Pinned</h2>
            {pinned.map((p) => (
              <div key={p.id} className="dash-pin" onContextMenu={(e) => openMenu(e, p, true)}>
                <a href={`/p/${p.id}`} title={nameOf(p)} draggable={false}>
                  <Icon name="file" /> <span>{nameOf(p)}</span>
                </a>
                <button aria-label={`Unpin ${nameOf(p)}`} title="Unpin" onClick={() => pin(p, false)}><Icon name="x" size={14} /></button>
              </div>
            ))}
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
          {here && team && !query.trim() ? (
            <h1 className="dash-path">
              <button onClick={() => openFolder(team.id, null)} {...dropProps(team.id, null)}>Files</button>
              {pathTo(here).map((f) => (
                <span key={f.id}>
                  <i aria-hidden>/</i>
                  {f.id === here.id ? <b>{nameOf(f)}</b> : <button onClick={() => openFolder(team.id, f.id)} {...dropProps(team.id, f)}>{nameOf(f)}</button>}
                </span>
              ))}
            </h1>
          ) : (
            <h1>{title}</h1>
          )}
          <div className="dash-actions">
            {target && (
              <details className="dash-create">
                <summary className="dash-new" aria-disabled={creating || undefined}>
                  Create <Icon name="chevron" size={14} />
                </summary>
                <div className="dash-menu" role="menu">
                  <button role="menuitem" disabled={creating} onClick={() => newFile(target.id)}>
                    <span className="dash-menu-check"><Icon name="file" size={16} /></span>
                    <span className="dash-menu-label">File</span>
                  </button>
                  <button role="menuitem" disabled={creating} onClick={() => newFolder(target.id)}>
                    <span className="dash-menu-check"><Icon name="folder" size={16} /></span>
                    <span className="dash-menu-label">Folder</span>
                  </button>
                </div>
              </details>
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
        ) : !shown.length && !shownFolders.length ? (
          <div className="dash-empty">
            <p>{query.trim() ? "Nothing matches your search." : inShared ? "No files shared with you." : inTrash ? "The trash is empty. Files you delete wait here for 30 days before they're deleted for good." : here ? "This folder is empty. Create something in it, or move files here." : "No files yet."}</p>
          </div>
        ) : layout === "grid" ? (<>
          {!!shownFolders.length && (
            <div className="dash-grid dash-folders">
              {shownFolders.map((f) => {
                const { slots, last } = inside(f);
                return (
                  <a key={f.id} className={`dash-folder${menu?.f?.id === f.id || selected === f.id ? " menu-open" : ""}`} {...folderProps(f)}>
                    <div className="dash-folder-slots">
                      {[0, 1, 2].map((i) => {
                        const it = slots[i];
                        return !it ? <div key={i} className="dash-thumb empty" /> : isFolder(it) ? <div key={i} className="dash-thumb"><FolderGlyph size={18} /></div> : <Preview key={i} thumb={it.thumb} />;
                      })}
                    </div>
                    <div className="dash-folder-foot">
                      <FolderGlyph />
                      <div className="dash-folder-text">
                        {renaming === f.id ? nameField(f) : <div className="dash-card-name">{nameOf(f)}</div>}
                        <div className="dash-card-when" suppressHydrationWarning>Updated {ago(last)}</div>
                      </div>
                    </div>
                  </a>
                );
              })}
            </div>
          )}
          <div className="dash-grid">
            {shown.map((p) => (
              <a key={p.id} href={inTrash ? undefined : `/p/${p.id}`} className={`dash-card${menu?.p?.id === p.id || selected === p.id ? " menu-open" : ""}${inTrash ? " trashed" : ""}`} {...fileClicks(p)} onContextMenu={(e) => openMenu(e, p)}>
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
        </>) : (
          <div className="dash-list" role="table">
            <div className="dash-row dash-row-head" role="row">
              <span role="columnheader">Name</span>
              <span role="columnheader">Team</span>
              <span role="columnheader">{inTrash ? "Deleted" : "Edited"}</span>
            </div>
            {shownFolders.map((f) => (
              <a key={f.id} className={`dash-row${menu?.f?.id === f.id || selected === f.id ? " menu-open" : ""}`} role="row" {...folderProps(f)}>
                <span className="dash-row-name" role="cell">
                  <span className="dash-row-folder"><FolderGlyph /></span>
                  {renaming === f.id ? nameField(f) : nameOf(f)}
                </span>
                <span role="cell">{teams.find((t) => t.id === f.teamId)?.name}</span>
                <span role="cell" suppressHydrationWarning>{ago(inside(f).last)}</span>
              </a>
            ))}
            {shown.map((p) => (
              <a key={p.id} href={inTrash ? undefined : `/p/${p.id}`} className={`dash-row${menu?.p?.id === p.id || selected === p.id ? " menu-open" : ""}${inTrash ? " trashed" : ""}`} role="row" {...fileClicks(p)} onContextMenu={(e) => openMenu(e, p)}>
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
        <div ref={menuEl} className="dash-ctx" role="menu" style={{ left: menu.x, top: menu.y }} onPointerDown={(e) => e.stopPropagation()} onContextMenu={(e) => e.preventDefault()}>
          {menu.f ? (
            <>
              <button role="menuitem" onClick={() => (setMenu(null), openFolder(menu.f.teamId, menu.f.id))}>
                Open
              </button>
              <hr />
              <button role="menuitem" disabled={!canOrganize(menu.f.teamId)} onClick={() => (setRenaming(menu.f.id), setMenu(null))}>
                Rename
              </button>
              <button role="menuitem" disabled={!canOrganize(menu.f.teamId) || (!placesFor(menu.f).length && !menu.f.parentId)} onClick={() => (setMoving(menu.f), setMenu(null))}>
                Move folder…
              </button>
              <button role="menuitem" className="danger" disabled={!canOrganize(menu.f.teamId)} onClick={() => removeFolder(menu.f)}>
                Delete folder
              </button>
            </>
          ) : menu.p.deletedAt ? (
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
              <button role="menuitem" onClick={() => pin(menu.p, !pins.includes(menu.p.id))}>
                {pins.includes(menu.p.id) ? "Unpin from sidebar" : "Pin to sidebar"}
              </button>
              <button role="menuitem" disabled={!teamEditor(menu.p) || !folders.some((f) => f.teamId === menu.p.teamId)} onClick={() => (setMoving(menu.p), setMenu(null))}>
                Move file…
              </button>
              <hr />
              {!menu.side && (
                <button role="menuitem" disabled={menu.p.role === "commenter"} onClick={() => (setRenaming(menu.p.id), setMenu(null))}>
                  Rename
                </button>
              )}
              <button role="menuitem" disabled={!teamEditor(menu.p)} onClick={() => duplicate(menu.p)}>
                Duplicate
              </button>
              {menu.p.shared ? (
                <button role="menuitem" onClick={() => hide(menu.p)}>
                  Remove from view
                </button>
              ) : (
                <button role="menuitem" className="danger" disabled={!teamEditor(menu.p)} onClick={() => remove(menu.p)}>
                  Delete
                </button>
              )}
            </>
          )}
        </div>
      )}

      {sharing && <ShareDialog projectId={sharing} onClose={() => setSharing(null)} onLeft={() => (setSharing(null), router.refresh())} />}
      {moving && (
        <MoveDialog
          key={moving.id}
          name={nameOf(moving)}
          from={whereIs(moving)}
          places={placesFor(moving).map(({ f, depth }) => ({ id: f.id, name: nameOf(f), depth }))}
          onClose={() => setMoving(null)}
          onMove={(to) => (setMoving(null), move(moving, to))}
        />
      )}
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

// Where to move a file or a folder: its team's folders, as a list to pick from.
function MoveDialog({ name, from, places, onClose, onMove }: { name: string; from: string | null; places: { id: string; name: string; depth: number }[]; onClose: () => void; onMove: (to: string | null) => void }) {
  const [to, setTo] = useState(from);
  const rows = [{ id: null as string | null, name: "Files", depth: 0 }, ...places.map((p) => ({ ...p, depth: p.depth + 1 }))];
  return (
    <Dialog small title={`Move “${name}”`} onClose={onClose}>
      <form onSubmit={(e) => (e.preventDefault(), to !== from && onMove(to))}>
        <div className="share-body">
          <div className="share-card move-list" role="radiogroup" aria-label="Move to">
            {rows.map((r) => (
              <label key={r.id ?? "top"} className="move-row" style={{ paddingLeft: 8 + Math.min(r.depth, 6) * 16 }} onDoubleClick={() => r.id !== from && onMove(r.id)}>
                <input type="radio" name="to" checked={to === r.id} autoFocus={r.id === from} onChange={() => setTo(r.id)} />
                {r.id ? <FolderGlyph size={16} /> : <Icon name="files" size={14} />}
                <span className="move-name">{r.name}</span>
                {r.id === from && <span className="move-here">Here now</span>}
              </label>
            ))}
          </div>
        </div>
        <footer className="share-foot">
          <span />
          <span className="share-buttons">
            <button type="button" className="share-text-btn" onClick={onClose}>Cancel</button>
            <button className="share-primary" disabled={to === from}>Move</button>
          </span>
        </footer>
      </form>
    </Dialog>
  );
}
