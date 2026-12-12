"use client";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  answerRequest, cancelInvite, fileAccess, inviteLink, setLinkAccess, inviteToFile, inviteToTeam, removeFromTeam, renameTeam, setFileRole, setTeamLinkAccess, setTeamRole, teamPeople,
  type Invited, type Result,
} from "@/app/sharing/actions";
import { snackbar } from "./snackbar";
import { avatarColor } from "@/lib/avatar-color";

// Sharing dialogs, like Figma's in what they do and Paper's in how they look: who has
// access and what they can do, then "Invite" opens its own step (email, role, a note,
// Cancel / Send invite). ShareDialog is for one file (from the projects page or the
// canvas), MembersDialog for a team.

type Role = "owner" | "admin" | "editor" | "commenter";
type Person = { id: string; name: string; email: string; role: Role; via?: "team" | "file"; teamRole?: Role | null };
type Invite = { id: string; email: string; role: Role };
type Option = { value: string; label: string; desc?: string; danger?: boolean };

const LABEL: Record<Role, string> = { owner: "Owner", admin: "Admin", editor: "Editor", commenter: "Viewer" };
const TEAM_DESC: Record<Role, string> = {
  owner: "Full control of the team, including its owners",
  admin: "Can manage members, files and team settings",
  editor: "Can create, edit, comment on and annotate files",
  commenter: "Can only view and comment on files",
};
const FILE_DESC: Record<Role, string> = {
  owner: TEAM_DESC.owner,
  admin: TEAM_DESC.admin,
  editor: "Can edit, comment on and annotate this file",
  commenter: "Can only view and comment on this file",
};
const options = (roles: Role[], desc: Record<Role, string>): Option[] => roles.map((r) => ({ value: r, label: LABEL[r], desc: desc[r] }));

const Chevron = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m6 9 6 6 6-6" /></svg>
);
const Check = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M20 6 9 17l-5-5" /></svg>
);

export function Dialog({ title, sub, label, small, onClose, children }: { title: React.ReactNode; sub?: React.ReactNode; label?: string; small?: boolean; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || document.querySelector(".share-menu")) return; // an open menu closes first
      e.stopPropagation();
      onClose();
    };
    addEventListener("keydown", onKey, true);
    return () => removeEventListener("keydown", onKey, true);
  }, [onClose]);
  return (
    <div className="share-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={small ? "share small" : "share"} role="dialog" aria-modal="true" aria-label={label ?? (typeof title === "string" ? title : "Share")}>
        <header className="share-head">
          <h2>{title}</h2>
          {sub && <p>{sub}</p>}
        </header>
        {children}
      </div>
    </div>
  );
}

// "who" picks the colour (an email), so each person keeps theirs; pending invites stay grey.
const Avatar = ({ name, who, pending }: { name: string; who?: string; pending?: boolean }) => (
  <span className={`share-avatar${pending ? " pending" : ""}`} style={pending ? undefined : { background: avatarColor(who || name) }} aria-hidden>
    {pending ? "@" : name.slice(0, 1).toUpperCase()}
  </span>
);

// A select whose options have a description under them, in a menu like macOS's.
// "field" is the big white card of the invite step; "inline" sits at the end of a row.
// "dots" is a ⋯ button whose options are actions (pass value "").
function Select({ options, value, onChange, variant = "inline", label, disabled }: { options: Option[]; value: string; onChange: (v: string) => void; variant?: "field" | "inline" | "dots"; label: string; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [pos, setPos] = useState<{ top: number; left: number; minWidth: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const activeRef = useRef(active);
  activeRef.current = active;
  const current = options.find((o) => o.value === value);

  const show = () => {
    if (disabled) return;
    setActive(Math.max(0, options.findIndex((o) => o.value === value)));
    setPos(null);
    setOpen(true);
  };
  const pick = (o?: Option) => {
    setOpen(false);
    button.current?.focus();
    if (o && o.value !== value) onChange(o.value);
  };
  // Fixed position from the button, so the dialog's scrolling list doesn't clip it; kept on screen.
  useLayoutEffect(() => {
    if (!open || !button.current) return;
    const b = button.current.getBoundingClientRect();
    const m = menu.current?.getBoundingClientRect();
    const w = Math.max(m?.width || 0, variant === "field" ? b.width : 0);
    const h = m?.height || 0;
    let left = variant === "field" ? b.left : b.right - w;
    left = Math.min(Math.max(8, left), innerWidth - w - 8);
    let top = b.bottom + 4;
    if (top + h > innerHeight - 8) top = Math.max(8, b.top - h - 4);
    setPos({ top, left, minWidth: variant === "field" ? b.width : 0 });
  }, [open, variant]);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!menu.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node)) setOpen(false);
    };
    const keys = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
        button.current?.focus();
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setActive((a) => (a + (e.key === "ArrowDown" ? 1 : options.length - 1)) % options.length);
      } else if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        pick(options[activeRef.current]);
      } else if (e.key === "Tab") setOpen(false);
    };
    addEventListener("pointerdown", away, true);
    addEventListener("keydown", keys, true);
    return () => {
      removeEventListener("pointerdown", away, true);
      removeEventListener("keydown", keys, true);
    };
  });

  return (
    <>
      <button
        type="button"
        ref={button}
        className={`share-select ${variant}${open ? " open" : ""}`}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={(e) => !open && (e.key === "ArrowDown" || e.key === "ArrowUp") && (e.preventDefault(), show())}
        disabled={disabled}
        aria-haspopup={variant === "dots" ? "menu" : "listbox"}
        aria-expanded={open}
        aria-label={label}
      >
        {variant === "dots" ? (
          <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden><circle cx="5" cy="12" r="1.6" /><circle cx="12" cy="12" r="1.6" /><circle cx="19" cy="12" r="1.6" /></svg>
        ) : (
          <>
            <span className="share-select-text">
              <span className="share-select-label">{current?.label}</span>
              {variant === "field" && current?.desc && <span className="share-select-desc">{current.desc}</span>}
            </span>
            {!disabled && <Chevron />}
          </>
        )}
      </button>
      {open && (
        <div
          className="share-menu"
          role="listbox"
          ref={menu}
          aria-label={label}
          style={pos ? { top: pos.top, left: pos.left, minWidth: pos.minWidth } : { visibility: "hidden", top: 0, left: 0 }}
        >
          {options.map((o, i) => (
            <div
              key={o.value}
              role="option"
              aria-selected={o.value === value}
              className={`share-option${i === active ? " active" : ""}${o.danger ? " danger" : ""}${o.danger && i > 0 ? " sep" : ""}${variant === "dots" ? " plain" : ""}`}
              onPointerEnter={() => setActive(i)}
              onClick={() => pick(o)}
            >
              <span className="share-option-check">{o.value === value && <Check />}</span>
              <span className="share-option-text">
                <span>{o.label}</span>
                {o.desc && <span className="share-option-desc">{o.desc}</span>}
              </span>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

const Info = ({ children }: { children: React.ReactNode }) => (
  <div className="share-note">
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden><circle cx="12" cy="12" r="10" /><path d="M12 16v-4M12 8h.01" /></svg>
    <p>{children}</p>
  </div>
);

function CopyButton({ text, label, get, className = "share-text-btn" }: { text?: string; label: React.ReactNode; get?: () => Promise<string | null>; className?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className={className}
      onClick={async () => {
        const value = text ?? (await get?.());
        if (!value) return;
        await navigator.clipboard.writeText(value);
        setDone(true);
        setTimeout(() => setDone(false), 1600);
      }}
    >
      {done ? "Copied" : label}
    </button>
  );
}

// The invite step: email, role, a note on what that role means, Cancel / Send invite.
// Sending closes it, and a snackbar confirms; when an email couldn't go out, the
// snackbar offers the invite link to send yourself.
const INVITED = "relay:invited";
function confirmInvites(results: Invited[]) {
  const emailed = results.filter((s) => s.status === "invited" && s.emailed);
  const unsent = results.filter((s) => s.status === "invited" && !s.emailed);
  const members = results.filter((s) => s.status === "member");
  const who = (list: Invited[]) => (list.length === 1 ? list[0].email : `${list.length} people`);
  const parts: string[] = [];
  if (emailed.length) parts.push(`Invite sent to ${who(emailed)}`);
  if (unsent.length) parts.push(`${emailed.length ? "Couldn't email" : "Invite made for"} ${who(unsent)}${emailed.length ? "" : ", but the email didn't send"}`);
  if (members.length) parts.push(`${who(members)} ${members.length === 1 ? "already has" : "already have"} access`);
  const links = unsent.map((s) => s.link).filter(Boolean).join("\n");
  snackbar(
    parts.join(". ") + ".",
    links ? { label: unsent.length === 1 ? "Copy link" : "Copy links", run: () => navigator.clipboard.writeText(links).then(() => snackbar(unsent.length === 1 ? "Invite link copied." : "Invite links copied.", undefined, 3000)) } : undefined,
    links ? 10000 : 5000,
  );
}
function InviteStep({ title, sub, roles, desc, initial, note, onInvite, onDone, onClose }: {
  title: string; sub: string; roles: Role[]; desc: Record<Role, string>; initial: Role;
  note: (r: Role) => React.ReactNode; onInvite: (emails: string, role: Role) => Promise<Result<Invited[]>>; onDone: () => void; onClose: () => void;
}) {
  const [emails, setEmails] = useState("");
  const [role, setRole] = useState<Role>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!emails.trim() || busy) return;
    setBusy(true);
    setError(null);
    const r = await onInvite(emails, role);
    setBusy(false);
    if (!r.ok) return setError(r.error);
    // Done: close, say what happened in a snackbar, and tell open pages (a team's
    // settings) to show the new invites, wherever this was sent from.
    onDone();
    confirmInvites(r.value);
    dispatchEvent(new CustomEvent(INVITED));
  };

  return (
    <Dialog title={title} sub={sub} onClose={onClose}>
      <form className="share-body" onSubmit={submit} id="share-invite">
        <label className="share-label">
          <span>Email</span>
          <input className="share-input" value={emails} onChange={(e) => setEmails(e.target.value)} placeholder="Comma separated emails" autoComplete="off" autoFocus />
        </label>
        <div className="share-label">
          <span>Role</span>
          <Select variant="field" label="Role" options={options(roles, desc)} value={role} onChange={(v) => setRole(v as Role)} disabled={roles.length === 1} />
        </div>
        <Info>{note(role)}</Info>
        {error && <p className="share-error">{error}</p>}
      </form>
      <footer className="share-foot">
        <span />
        <span className="share-buttons">
          <button type="button" className="share-text-btn" onClick={onDone}>Cancel</button>
          <button className="share-primary" form="share-invite" disabled={busy || !emails.trim()}>{busy ? "Sending…" : "Send invite"}</button>
        </span>
      </footer>
    </Dialog>
  );
}

function PendingInvites({ invites, canManage, onChange, setError }: { invites: Invite[]; canManage: boolean; onChange: () => void; setError: (e: string | null) => void }) {
  return (
    <>
      {invites.map((i) => (
        <li key={i.id} className="share-person">
          <Avatar name={i.email} pending />
          <span className="share-who">
            <span className="share-name">{i.email}</span>
            <span className="share-email">Invited as {LABEL[i.role].toLowerCase()}</span>
          </span>
          {canManage && (
            <span className="share-actions">
              <CopyButton label="Copy link" get={async () => {
                const r = await inviteLink(i.id);
                if (!r.ok) setError(r.error);
                return r.ok ? r.value : null;
              }} />
              <button type="button" className="share-text-btn" onClick={async () => {
                const r = await cancelInvite(i.id);
                if (!r.ok) return setError(r.error);
                onChange();
              }}>Remove</button>
            </span>
          )}
        </li>
      ))}
    </>
  );
}

const PersonRow = ({ p, you, children }: { p: Person; you: boolean; children: React.ReactNode }) => (
  <li className="share-person">
    <Avatar name={p.name} who={p.email} />
    <span className="share-who">
      <span className="share-name">{p.name}{you && <span className="share-you"> (you)</span>}</span>
      <span className="share-email">{p.email}</span>
    </span>
    {children}
  </li>
);

// Who you are, asked once per page load and shared by every dialog.
let meOnce: Promise<string | null> | null = null;
let meKnown: string | null = null;
function useMe() {
  const [me, setMe] = useState<string | null>(meKnown);
  useEffect(() => {
    meOnce ??= fetch("/api/me").then((r) => r.json()).then((m) => (meKnown = m.email?.toLowerCase() || null), () => ((meOnce = null), null));
    meOnce.then(setMe);
  }, []);
  return me;
}

// ---------------------------------------------------------------- one file

export function ShareDialog({ projectId, onClose, onLeft }: { projectId: string; onClose: () => void; onLeft?: () => void }) {
  const [data, setData] = useState<{ file: string; team: string; role: Role; linkAccess: "invited" | "view"; people: Person[]; invites: Invite[]; requests: { id: string; name: string; email: string }[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const answer = async (id: string, yes: boolean) => {
    setError(null);
    const r = await answerRequest(id, yes);
    if (!r.ok) setError(r.error);
    load();
  };
  // Invite by email, right at the top, like Figma's share dialog.
  const [emails, setEmails] = useState("");
  const [sending, setSending] = useState(false);
  const invite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!emails.trim() || sending) return;
    setSending(true);
    setError(null);
    const r = await inviteToFile(projectId, emails, "editor");
    setSending(false);
    if (!r.ok) return setError(r.error);
    setEmails("");
    confirmInvites(r.value);
    dispatchEvent(new CustomEvent(INVITED));
    load();
  };
  const me = useMe();
  const load = useCallback(async () => {
    const r = await fileAccess(projectId);
    if (!r.ok) return setError(r.error);
    setData(r.value as any);
  }, [projectId]);
  useEffect(() => void load(), [load]);
  const canEdit = data?.role === "owner" || data?.role === "admin" || data?.role === "editor";
  const change = async (p: Person, value: string) => {
    setError(null);
    const leaving = value === "remove" && p.email.toLowerCase() === me;
    if (leaving && !confirm(`Leave “${data!.file}”? You'll need a new invite to open it again.`)) return;
    const r = await setFileRole(projectId, p.id, value === "remove" ? null : value);
    if (!r.ok) return setError(r.error);
    if (leaving) return onLeft ? onLeft() : location.assign("/projects");
    load();
  };

  return (
    <Dialog title="Share" label={data ? `Share “${data.file}”` : "Share"} sub={data && <>“{data.file}” in {data.team}</>} onClose={onClose}>
      <div className="share-body">
        {canEdit && (
          <form className="share-inline" onSubmit={invite}>
            <input className="share-input" value={emails} onChange={(e) => setEmails(e.target.value)} placeholder="Add people by email, separated by commas" aria-label="Invite people by email" autoComplete="off" autoFocus />
            <button className="share-primary" disabled={sending || !emails.trim()}>{sending ? "Inviting…" : "Invite"}</button>
          </form>
        )}
        {error && <p className="share-error">{error}</p>}
        {!data ? (
          <p className="share-muted">Loading…</p>
        ) : (
          <>
            {data.requests.length > 0 && (
              <div className="share-label">
                <span>Asking for access</span>
                <ul className="share-card share-people">
                  {data.requests.map((r) => (
                    <li key={r.id} className="share-person">
                      <Avatar name={r.name} who={r.email} />
                      <span className="share-who">
                        <span className="share-name">{r.name}</span>
                        <span className="share-email">{r.email}</span>
                      </span>
                      <span className="share-asks">
                        <button type="button" className="share-text-btn" onClick={() => answer(r.id, false)}>Decline</button>
                        <button type="button" className="share-primary" onClick={() => answer(r.id, true)}>Give access</button>
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div className="share-label">
              <span>People in this file</span>
              <ul className="share-card share-people">
                {data.people.map((p) => {
                  const you = p.email.toLowerCase() === me;
                  return (
                    <PersonRow key={p.id} p={p} you={you}>
                      {p.via === "file" && (canEdit || you) ? (
                        <Select
                          label={`What ${p.name} can do`}
                          options={[...options(["editor"], FILE_DESC), { value: "remove", label: you ? "Leave file" : "Remove", danger: true }]}
                          value={p.role}
                          onChange={(v) => change(p, v)}
                        />
                      ) : (
                        <span className="share-fixed" title={p.via === "team" ? `From the ${data.team} team` : undefined}>
                          {LABEL[p.role]}
                          {p.via === "team" && <span className="share-via"> · team</span>}
                        </span>
                      )}
                    </PersonRow>
                  );
                })}
                <PendingInvites invites={data.invites} canManage={canEdit} onChange={load} setError={setError} />
              </ul>
            </div>
            <div className="share-label">
              <span>General access</span>
              <div className="share-card share-general">
                <span className={`share-general-icon${data.linkAccess === "view" ? " open" : ""}`} aria-hidden>
                  {data.linkAccess === "view" ? (
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10" /><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20M2 12h20" /></svg>
                  ) : (
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"><rect width="18" height="11" x="3" y="11" rx="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></svg>
                  )}
                </span>
                <span className="share-who">
                  <span className="share-name">{data.linkAccess === "view" ? "Anyone with the link" : "Only people invited"}</span>
                  <span className="share-email">{data.linkAccess === "view" ? "Can view and see comments, no sign-in needed" : `Everyone in ${data.team}, and anyone added above`}</span>
                </span>
                {canEdit && (
                  <Select
                    label="Who the link is for"
                    options={[
                      { value: "invited", label: "Restricted", desc: "Only people invited can open it" },
                      { value: "view", label: "Can view", desc: "Anyone with the link can view and see comments" },
                    ]}
                    value={data.linkAccess}
                    onChange={async (v) => {
                      const access = v as "invited" | "view";
                      setData({ ...data, linkAccess: access });
                      const r = await setLinkAccess(projectId, access);
                      if (!r.ok) (setError(r.error), load());
                    }}
                  />
                )}
              </div>
            </div>
          </>
        )}
      </div>
      <footer className="share-foot">
        <CopyButton
          text={typeof location !== "undefined" ? `${location.origin}/p/${projectId}` : ""}
          className="share-text-btn share-copy"
          label={<><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" /><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" /></svg>Copy link</>}
        />
        <span className="share-buttons">
          <button type="button" className="share-primary" onClick={onClose}>Done</button>
        </span>
      </footer>
    </Dialog>
  );
}

// ---------------------------------------------------------------- a team

// inviteFirst: open on the invite step (the sidebar's "Invite members"); leaving it closes the dialog.
export function MembersDialog({ orgId, onClose, inviteFirst }: { orgId: string; onClose: () => void; inviteFirst?: boolean }) {
  const [data, setData] = useState<{ team: string; role: Role; members: Person[]; invites: Invite[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [inviting, setInviting] = useState(!!inviteFirst);
  const me = useMe();
  const load = useCallback(async () => {
    const r = await teamPeople(orgId);
    if (!r.ok) return setError(r.error);
    setData(r.value as any);
  }, [orgId]);
  useEffect(() => void load(), [load]);
  const owner = data?.role === "owner";
  const manager = owner || data?.role === "admin"; // owners and admins manage members; only owners touch owners
  const canInvite = manager || data?.role === "editor";
  const grantable: Role[] = owner ? ["owner", "admin", "editor"] : manager ? ["admin", "editor"] : ["editor"];
  const change = async (p: Person, value: string) => {
    setError(null);
    const you = p.email.toLowerCase() === me;
    if (value === "remove") {
      if (!confirm(you ? `Leave the ${data!.team} team? You'll lose access to its files.` : `Remove ${p.name} from the ${data!.team} team?`)) return;
      const r = await removeFromTeam(orgId, p.id);
      if (!r.ok) return setError(r.error);
      if (you) return location.assign("/projects");
    } else {
      const r = await setTeamRole(orgId, p.id, value);
      if (!r.ok) return setError(r.error);
    }
    load();
  };

  if (inviting && data)
    return (
      <InviteStep
        title="Invite members"
        sub={`Send an email invite to a coworker to join ${data.team}.`}
        roles={grantable}
        desc={TEAM_DESC}
        initial="editor"
        note={(r) =>
          r === "owner" ? <>Owners have full control of {data.team}, including removing other owners.</>
          : r === "admin" ? <>Admins can invite and remove members and delete files for good, but can't change owners.</>
          : <>{LABEL[r]}s get access to every file in {data.team}. To share just one file, use Share on that file.</>
        }
        onInvite={(emails, role) => inviteToTeam(orgId, emails, role)}
        onDone={() => (inviteFirst ? onClose() : (setInviting(false), load()))}
        onClose={onClose}
      />
    );

  return (
    <Dialog title="Members" sub={data && `${data.team} · ${data.members.length} ${data.members.length === 1 ? "member" : "members"}`} onClose={onClose}>
      <div className="share-body">
        {error && <p className="share-error">{error}</p>}
        {!data ? (
          <p className="share-muted">Loading…</p>
        ) : (
          <ul className="share-card share-people">
            {data.members.map((p) => {
              const you = p.email.toLowerCase() === me;
              const manages = manager && (owner || p.role !== "owner");
              return (
                <PersonRow key={p.id} p={p} you={you}>
                  {manages || you ? (
                    <Select
                      label={`What ${p.name} can do`}
                      options={[...options(manages ? grantable : [p.role], TEAM_DESC), { value: "remove", label: you ? "Leave team" : "Remove from team", danger: true }]}
                      value={p.role}
                      onChange={(v) => change(p, v)}
                    />
                  ) : (
                    <span className="share-fixed">{LABEL[p.role]}</span>
                  )}
                </PersonRow>
              );
            })}
            <PendingInvites invites={data.invites} canManage={canInvite} onChange={load} setError={setError} />
          </ul>
        )}
      </div>
      <footer className="share-foot">
        <span />
        <span className="share-buttons">
          <button type="button" className="share-text-btn" onClick={onClose}>Done</button>
          {canInvite && <button type="button" className="share-primary" onClick={() => setInviting(true)}>Invite members</button>}
        </span>
      </footer>
    </Dialog>
  );
}

// ---------------------------------------------------------------- a team's settings page

const ago = (iso?: string | null) => {
  if (!iso) return "Never";
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (s < 3600) return "Just now";
  if (s < 86400) return `${Math.floor(s / 3600)} ${Math.floor(s / 3600) === 1 ? "hour" : "hours"} ago`;
  const d = Math.floor(s / 86400);
  if (d < 30) return d === 1 ? "Yesterday" : `${d} days ago`;
  const m = Math.floor(d / 30);
  return m < 12 ? `${m} ${m === 1 ? "month" : "months"} ago` : `${Math.floor(m / 12)} ${Math.floor(m / 12) === 1 ? "year" : "years"} ago`;
};

const Globe = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden><circle cx="12" cy="12" r="10" /><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20M2 12h20" /></svg>
);
const Lock = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden><rect width="18" height="11" x="3" y="11" rx="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></svg>
);

/** "{Team} settings", in the projects page's main area: Members (who's in it, their
 *  roles, invites) and Settings (the team's name, and new files' link access). */
type TeamData = { team: string; role: Role; linkAccess: "invited" | "view"; members: (Person & { lastSeen?: string | null })[]; invites: (Invite & { created_at?: string })[] };
// Teams' settings data, kept for the page's life: the settings page shows what it had at
// once and refreshes quietly. prefetchTeam warms it (the projects page calls it on load
// and when you hover Settings), and a request already on its way is shared.
const teamCache = new Map<string, TeamData>();
const teamLoading = new Map<string, Promise<Result<TeamData>>>();
function fetchTeam(orgId: string): Promise<Result<TeamData>> {
  let p = teamLoading.get(orgId);
  if (!p) {
    p = (teamPeople(orgId) as Promise<Result<TeamData>>).then((r) => {
      if (r.ok) teamCache.set(orgId, r.value);
      return r;
    }).finally(() => teamLoading.delete(orgId));
    teamLoading.set(orgId, p);
  }
  return p;
}
export function prefetchTeam(orgId: string) {
  if (!teamCache.has(orgId)) fetchTeam(orgId).catch(() => {});
}

// The Settings page's heading and tabs: the team's, then your own account.
export type SettingsTab = "members" | "settings" | "account";
export function SettingsHead({ team, tab, onTab }: { team?: string; tab: SettingsTab; onTab: (t: SettingsTab) => void }) {
  const tabs: [SettingsTab, string][] = [["members", "Members"], ["settings", "Settings"], ["account", "Account"]];
  return (
    <header className="tset-head">
      <h1>{tab === "account" ? "Your account" : team ? `${team} settings` : "Team settings"}</h1>
      <nav className="tset-tabs" role="tablist">
        {tabs.filter(([id]) => team || id === "account").map(([id, label]) => (
          <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? "on" : ""} onClick={() => onTab(id)}>{label}</button>
        ))}
      </nav>
    </header>
  );
}

// The team's tabs, under SettingsHead.
export function TeamSettings({ orgId, teamName, tab, onChanged }: { orgId: string; teamName?: string; tab: "members" | "settings"; onChanged: () => void }) {
  const [data, setData] = useState<TeamData | null>(() => teamCache.get(orgId) ?? null);
  const [error, setError] = useState<string | null>(null);
  const [inviting, setInviting] = useState(false);
  const [query, setQuery] = useState<string | null>(null); // null: the search is closed
  const [name, setName] = useState(() => teamCache.get(orgId)?.team ?? teamName ?? "");
  const [saved, setSaved] = useState(false);
  const me = useMe();
  const load = useCallback(async () => {
    teamLoading.delete(orgId); // after a change, ask again rather than share an older request
    const r = await fetchTeam(orgId);
    if (!r.ok) return setError(r.error);
    setData(r.value);
    setName(r.value.team);
  }, [orgId]);
  useEffect(() => {
    // Shown from the cache already, if it had this team; either way, ask for the latest.
    fetchTeam(orgId).then((r) => (r.ok ? (setData(r.value), setName(r.value.team)) : setError(r.error)));
  }, [orgId]);
  // Changes made here (a rename, file access) stay in the cache for next time.
  useEffect(() => void (data && teamCache.set(orgId, data)), [orgId, data]);
  // Invites sent from elsewhere (the sidebar's "Invite members") show up here too.
  useEffect(() => {
    const reload = () => void load();
    addEventListener(INVITED, reload);
    return () => removeEventListener(INVITED, reload);
  }, [load]);

  if (!data)
    return (
        <div className="tset-body" aria-busy="true">
          {error ? (
            <p className="share-error">{error}</p>
          ) : (
            <div className="tset-skeleton" aria-hidden>
              <div className="tset-bar"><span className="sk" style={{ width: 90 }} /><span className="sk" style={{ width: 132, height: 32, borderRadius: 7 }} /></div>
              {[0, 1, 2].map((i) => (
                <div className="tset-sk-row" key={i}>
                  <span className="sk" style={{ width: 32, height: 32, borderRadius: "50%" }} />
                  <span className="tset-sk-who"><span className="sk" style={{ width: 120 }} /><span className="sk" style={{ width: 180, height: 10 }} /></span>
                  <span className="sk" style={{ width: 56 }} />
                  <span className="sk" style={{ width: 70 }} />
                </div>
              ))}
            </div>
          )}
        </div>
    );

  const owner = data.role === "owner";
  const manager = owner || data.role === "admin";
  const canInvite = manager || data.role === "editor";
  const grantable: Role[] = owner ? ["owner", "admin", "editor"] : manager ? ["admin", "editor"] : ["editor"];
  const q = (query || "").trim().toLowerCase();
  const match = (s: string) => !q || s.toLowerCase().includes(q);
  const members = data.members.filter((p) => match(p.name) || match(p.email));
  const invites = data.invites.filter((i) => match(i.email));

  const change = async (p: Person, value: string) => {
    setError(null);
    const you = p.email.toLowerCase() === me;
    if (value === "remove") {
      if (!confirm(you ? `Leave the ${data.team} team? You'll lose access to its files.` : `Remove ${p.name} from the ${data.team} team?`)) return;
      const r = await removeFromTeam(orgId, p.id);
      if (!r.ok) return setError(r.error);
      if (you) return location.assign("/projects");
    } else {
      const r = await setTeamRole(orgId, p.id, value);
      if (!r.ok) return setError(r.error);
    }
    load();
  };
  const saveName = async () => {
    const clean = name.trim();
    if (!clean || clean === data.team) return setName(data.team);
    setError(null);
    const r = await renameTeam(orgId, clean);
    if (!r.ok) return (setError(r.error), setName(data.team));
    setData({ ...data, team: r.value as string });
    setName(r.value as string);
    setSaved(true);
    setTimeout(() => setSaved(false), 1600);
    onChanged();
  };

  return (
    <>
      <div className="tset-body">
        {error && <p className="share-error">{error}</p>}
        {tab === "members" ? (
          <>
            <div className="tset-bar">
              <span className="tset-count">{data.members.length} {data.members.length === 1 ? "member" : "members"}{data.invites.length > 0 && <span className="tset-muted"> · {data.invites.length} invited</span>}</span>
              <span className="tset-bar-actions">
                {query === null ? (
                  <button className="tset-icon" aria-label="Search members" title="Search members" onClick={() => setQuery("")}>
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m21 21-4.34-4.34M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16Z" /></svg>
                  </button>
                ) : (
                  <input className="tset-search" autoFocus value={query} placeholder="Search members" aria-label="Search members" onChange={(e) => setQuery(e.target.value)} onBlur={() => !query && setQuery(null)} onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), setQuery(null))} />
                )}
                {canInvite && (
                  <button className="tset-invite" onClick={() => setInviting(true)}>
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z" /></svg>
                    Invite members
                  </button>
                )}
              </span>
            </div>
            <table className="tset-table">
              <thead>
                <tr><th>Member</th><th>Role</th><th>Last seen</th><th aria-label="Actions" /></tr>
              </thead>
              <tbody>
                {members.map((p) => {
                  const you = p.email.toLowerCase() === me;
                  const manages = manager && (owner || p.role !== "owner");
                  return (
                    <tr key={p.id}>
                      <td>
                        <span className="tset-who">
                          <Avatar name={p.name} who={p.email} />
                          <span className="share-who">
                            <span className="share-name">{p.name}{you && <span className="share-you"> (you)</span>}</span>
                            <span className="share-email">{p.email}</span>
                          </span>
                        </span>
                      </td>
                      <td>{manages ? <Select label={`What ${p.name} can do`} options={options(grantable, TEAM_DESC)} value={p.role} onChange={(v) => change(p, v)} /> : <span className="tset-role">{LABEL[p.role]}</span>}</td>
                      <td className="tset-muted">{you ? "Now" : ago(p.lastSeen)}</td>
                      <td className="tset-more">
                        {(manages || you) && (
                          <Select variant="dots" label={`More for ${p.name}`} value="" onChange={(v) => change(p, v)}
                            options={[{ value: "remove", label: you ? "Leave team" : "Remove from team", danger: true }]} />
                        )}
                      </td>
                    </tr>
                  );
                })}
                {invites.map((i) => (
                  <tr key={i.id}>
                    <td>
                      <span className="tset-who">
                        <Avatar name={i.email} pending />
                        <span className="share-who">
                          <span className="share-name">{i.email}</span>
                          <span className="share-email">Invited</span>
                        </span>
                      </span>
                    </td>
                    <td><span className="tset-role">{LABEL[i.role]}</span></td>
                    <td className="tset-muted">{i.created_at ? `Invited ${ago(i.created_at).toLowerCase()}` : "Invited"}</td>
                    <td className="tset-more">
                      <Select variant="dots" label={`More for ${i.email}`} value=""
                        options={[{ value: "copy", label: "Copy invite link" }, { value: "cancel", label: "Cancel invite", danger: true }]}
                        onChange={async (v) => {
                          setError(null);
                          if (v === "copy") {
                            const r = await inviteLink(i.id);
                            if (!r.ok) return setError(r.error);
                            await navigator.clipboard.writeText(r.value as string);
                          } else {
                            const r = await cancelInvite(i.id);
                            if (!r.ok) return setError(r.error);
                            load();
                          }
                        }} />
                    </td>
                  </tr>
                ))}
                {!members.length && !invites.length && (
                  <tr><td colSpan={4} className="tset-muted tset-none">No one matches “{query}”.</td></tr>
                )}
              </tbody>
            </table>
          </>
        ) : (
          <div className="tset-rows">
            <div className="tset-row">
              <label htmlFor="tset-name">Team name</label>
              <span className="tset-field">
                <input id="tset-name" className="tset-input" value={name} disabled={!manager} maxLength={80}
                  onChange={(e) => setName(e.target.value)} onBlur={saveName}
                  onKeyDown={(e) => (e.key === "Enter" ? e.currentTarget.blur() : e.key === "Escape" && (e.stopPropagation(), setName(data.team), setTimeout(() => e.currentTarget?.blur())))} />
                {saved && <span className="tset-saved">Saved</span>}
              </span>
            </div>
            <div className="tset-row">
              <span>
                <span className="tset-label">File access</span>
                <span className="tset-desc">The default access level for new files in your team.</span>
              </span>
              <span className="tset-access">
                {data.linkAccess === "view" ? <Globe /> : <Lock />}
                <Select label="Default file access" disabled={!manager}
                  options={[
                    { value: "invited", label: "Only people invited", desc: "The team and people invited to the file" },
                    { value: "view", label: "Anyone with the link can view", desc: "And see comments, no sign-in needed" },
                  ]}
                  value={data.linkAccess}
                  onChange={async (v) => {
                    const access = v as "invited" | "view";
                    setData({ ...data, linkAccess: access });
                    const r = await setTeamLinkAccess(orgId, access);
                    if (!r.ok) (setError(r.error), load());
                  }} />
              </span>
            </div>
            {!manager && <p className="tset-muted">Only owners and admins can change these.</p>}
          </div>
        )}
      </div>
      {inviting && (
        <InviteStep
          title="Invite members"
          sub={`Send an email invite to a coworker to join ${data.team}.`}
          roles={grantable}
          desc={TEAM_DESC}
          initial="editor"
          note={(r) =>
            r === "owner" ? <>Owners have full control of {data.team}, including removing other owners.</>
            : r === "admin" ? <>Admins can invite and remove members and delete files for good, but can't change owners.</>
            : <>{LABEL[r]}s get access to every file in {data.team}. To share just one file, use Share on that file.</>
          }
          onInvite={(emails, role) => inviteToTeam(orgId, emails, role)}
          onDone={() => (setInviting(false), load())}
          onClose={() => (setInviting(false), load())}
        />
      )}
    </>
  );
}
