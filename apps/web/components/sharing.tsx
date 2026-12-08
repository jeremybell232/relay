"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  cancelInvite, fileAccess, inviteLink, setLinkAccess, inviteToFile, inviteToTeam, removeFromTeam, setFileRole, setTeamRole, teamPeople,
  type Invited, type Result,
} from "@/app/sharing/actions";

// Sharing dialogs, like Figma's: invite by email with what they can do, see who has
// access, change or remove it, and copy links. ShareDialog is for one file (from the
// projects page or the canvas), MembersDialog for a team.

type Role = "owner" | "admin" | "editor" | "commenter";
type Person = { id: string; name: string; email: string; role: Role; via?: "team" | "file"; teamRole?: Role | null };
type Invite = { id: string; email: string; role: Role };

const LABEL: Record<Role, string> = { owner: "Owner", admin: "Admin", editor: "Can edit", commenter: "Can view" };

function Dialog({ title, sub, onClose, children }: { title: React.ReactNode; sub?: React.ReactNode; onClose: () => void; children: React.ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      onClose();
    };
    addEventListener("keydown", onKey, true);
    box.current?.querySelector<HTMLInputElement>("input")?.focus();
    return () => removeEventListener("keydown", onKey, true);
  }, [onClose]);
  return (
    <div className="share-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="share" role="dialog" aria-modal="true" aria-label={typeof title === "string" ? title : "Share"} ref={box}>
        <header className="share-head">
          <div>
            <h2>{title}</h2>
            {sub && <p>{sub}</p>}
          </div>
          <button className="share-x" onClick={onClose} aria-label="Close">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12" /></svg>
          </button>
        </header>
        {children}
      </div>
    </div>
  );
}

const Avatar = ({ name, pending }: { name: string; pending?: boolean }) => (
  <span className={`share-avatar${pending ? " pending" : ""}`} aria-hidden>
    {pending ? "@" : name.slice(0, 1).toUpperCase()}
  </span>
);

// The invite row: addresses, what they can do, Invite. Then each new invite's link.
function InviteForm({ roles, initial, onInvite }: { roles: Role[]; initial: Role; onInvite: (emails: string, role: Role) => Promise<Result<Invited[]>> }) {
  const [emails, setEmails] = useState("");
  const [role, setRole] = useState<Role>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<Invited[]>([]);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!emails.trim()) return;
    setBusy(true);
    setError(null);
    const r = await onInvite(emails, role);
    setBusy(false);
    if (!r.ok) return setError(r.error);
    setEmails("");
    setSent(r.value);
  };
  const unsent = sent.filter((s) => s.status === "invited" && !s.emailed);
  return (
    <>
      <form className="share-invite" onSubmit={submit}>
        <div className="share-field">
          <input value={emails} onChange={(e) => setEmails(e.target.value)} placeholder="Add emails, separated by commas" aria-label="Email addresses" autoComplete="off" />
          <RolePicker roles={roles} value={role} onChange={setRole} />
        </div>
        <button className="share-primary" disabled={busy || !emails.trim()}>{busy ? "Inviting…" : "Invite"}</button>
      </form>
      {error && <p className="share-error">{error}</p>}
      {sent.length > 0 && (
        <div className="share-sent">
          {sent.filter((s) => s.status === "member").map((s) => (
            <p key={s.email}>{s.email} already has access.</p>
          ))}
          {sent.some((s) => s.emailed) && <p>Invite emailed to {sent.filter((s) => s.emailed).map((s) => s.email).join(", ")}.</p>}
          {unsent.length > 0 && (
            <>
              <p>Send {unsent.length === 1 ? "them their" : "each their"} invite link:</p>
              {unsent.map((s) => (
                <div className="share-link-row" key={s.email}>
                  <span>{s.email}</span>
                  <CopyButton text={s.link!} label="Copy invite link" />
                </div>
              ))}
            </>
          )}
        </div>
      )}
    </>
  );
}

function RolePicker({ roles, value, onChange, extra, disabled }: { roles: Role[]; value: Role; onChange: (r: any) => void; extra?: { value: string; label: string }[]; disabled?: boolean }) {
  return (
    <span className="share-role">
      <select value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled} aria-label="What they can do">
        {roles.map((r) => (
          <option key={r} value={r}>{LABEL[r]}</option>
        ))}
        {extra?.map((x) => (
          <option key={x.value} value={x.value}>{x.label}</option>
        ))}
      </select>
      {!disabled && <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m6 9 6 6 6-6" /></svg>}
    </span>
  );
}

function CopyButton({ text, label, get }: { text?: string; label: string; get?: () => Promise<string | null> }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="share-ghost"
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

function PendingInvites({ invites, roleOf, canManage, onChange, setError }: { invites: Invite[]; roleOf: (r: Role) => string; canManage: boolean; onChange: () => void; setError: (e: string | null) => void }) {
  if (!invites.length) return null;
  return (
    <>
      {invites.map((i) => (
        <li key={i.id} className="share-person">
          <Avatar name={i.email} pending />
          <span className="share-who">
            <span className="share-name">{i.email}</span>
            <span className="share-email">Invited · {roleOf(i.role)}</span>
          </span>
          {canManage && (
            <span className="share-actions">
              <CopyButton label="Copy link" get={async () => {
                const r = await inviteLink(i.id);
                if (!r.ok) setError(r.error);
                return r.ok ? r.value : null;
              }} />
              <button type="button" className="share-ghost" onClick={async () => {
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

// ---------------------------------------------------------------- one file

export function ShareDialog({ projectId, onClose, onLeft }: { projectId: string; onClose: () => void; onLeft?: () => void }) {
  const [data, setData] = useState<{ file: string; team: string; role: Role; linkAccess: "invited" | "view"; people: Person[]; invites: Invite[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [me, setMe] = useState<string | null>(null);
  const load = useCallback(async () => {
    const r = await fileAccess(projectId);
    if (!r.ok) return setError(r.error);
    setData(r.value as any);
  }, [projectId]);
  useEffect(() => {
    load();
    fetch("/api/me").then((r) => r.json()).then((m) => setMe(m.email?.toLowerCase() || null), () => {});
  }, [load]);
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
    <Dialog title={data ? `Share “${data.file}”` : "Share"} sub={data && <>In {data.team}</>} onClose={onClose}>
      {canEdit && <InviteForm roles={["editor", "commenter"]} initial="editor" onInvite={(emails, role) => inviteToFile(projectId, emails, role).then((r) => (r.ok && load(), r))} />}
      {error && <p className="share-error">{error}</p>}
      <h3 className="share-sub">Who has access</h3>
      {!data ? (
        <p className="share-muted">Loading…</p>
      ) : (
        <ul className="share-people">
          {data.people.map((p) => {
            const you = p.email.toLowerCase() === me;
            return (
              <li key={p.id} className="share-person">
                <Avatar name={p.name} />
                <span className="share-who">
                  <span className="share-name">{p.name}{you && <span className="share-you"> (you)</span>}</span>
                  <span className="share-email">{p.email}</span>
                </span>
                {p.via === "file" && (canEdit || you) ? (
                  <RolePicker
                    roles={canEdit ? ["editor", "commenter"] : [p.role]}
                    value={p.role}
                    onChange={(v) => change(p, v)}
                    extra={[{ value: "remove", label: you ? "Leave" : "Remove" }]}
                  />
                ) : (
                  <span className="share-fixed" title={p.via === "team" ? `From the ${data.team} team` : undefined}>
                    {LABEL[p.role]}
                    {p.via === "team" && <span className="share-via"> · team</span>}
                  </span>
                )}
              </li>
            );
          })}
          <PendingInvites invites={data.invites} roleOf={(r) => LABEL[r].toLowerCase()} canManage={canEdit} onChange={load} setError={setError} />
        </ul>
      )}
      <footer className="share-foot">
        {data ? (
          <span className="share-general">
            <span className={`share-general-icon${data.linkAccess === "view" ? " open" : ""}`} aria-hidden>
              {data.linkAccess === "view" ? (
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10" /><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20M2 12h20" /></svg>
              ) : (
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"><rect width="18" height="11" x="3" y="11" rx="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></svg>
              )}
            </span>
            {canEdit ? (
              <span className="share-role share-general-pick">
                <select
                  value={data.linkAccess}
                  aria-label="Who the link is for"
                  onChange={async (e) => {
                    const access = e.target.value as "invited" | "view";
                    setData({ ...data, linkAccess: access });
                    const r = await setLinkAccess(projectId, access);
                    if (!r.ok) (setError(r.error), load());
                  }}
                >
                  <option value="invited">Only people invited</option>
                  <option value="view">Anyone with the link can view</option>
                </select>
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m6 9 6 6 6-6" /></svg>
              </span>
            ) : (
              <span className="share-muted">{data.linkAccess === "view" ? "Anyone with the link can view" : "Only people invited"}</span>
            )}
          </span>
        ) : (
          <span />
        )}
        <CopyButton text={typeof location !== "undefined" ? `${location.origin}/p/${projectId}` : ""} label="Copy link" />
      </footer>
    </Dialog>
  );
}

// ---------------------------------------------------------------- a team

export function MembersDialog({ orgId, onClose }: { orgId: string; onClose: () => void }) {
  const [data, setData] = useState<{ team: string; role: Role; members: Person[]; invites: Invite[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [me, setMe] = useState<string | null>(null);
  const load = useCallback(async () => {
    const r = await teamPeople(orgId);
    if (!r.ok) return setError(r.error);
    setData(r.value as any);
  }, [orgId]);
  useEffect(() => {
    load();
    fetch("/api/me").then((r) => r.json()).then((m) => setMe(m.email?.toLowerCase() || null), () => {});
  }, [load]);
  const owner = data?.role === "owner";
  const manager = owner || data?.role === "admin"; // owners and admins manage members; only owners touch owners
  const canInvite = manager || data?.role === "editor";
  const grantable: Role[] = owner ? ["owner", "admin", "editor", "commenter"] : manager ? ["admin", "editor", "commenter"] : ["editor", "commenter"];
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
  return (
    <Dialog title={data ? `${data.team} members` : "Members"} sub={data && `${data.members.length} ${data.members.length === 1 ? "member" : "members"}`} onClose={onClose}>
      {canInvite && (
        <InviteForm roles={grantable} initial="editor" onInvite={(emails, role) => inviteToTeam(orgId, emails, role).then((r) => (r.ok && load(), r))} />
      )}
      {error && <p className="share-error">{error}</p>}
      <h3 className="share-sub">Members</h3>
      {!data ? (
        <p className="share-muted">Loading…</p>
      ) : (
        <ul className="share-people">
          {data.members.map((p) => {
            const you = p.email.toLowerCase() === me;
            return (
              <li key={p.id} className="share-person">
                <Avatar name={p.name} />
                <span className="share-who">
                  <span className="share-name">{p.name}{you && <span className="share-you"> (you)</span>}</span>
                  <span className="share-email">{p.email}</span>
                </span>
                {(manager && (owner || p.role !== "owner")) || you ? (
                  <RolePicker
                    roles={manager && (owner || p.role !== "owner") ? grantable : [p.role]}
                    value={p.role}
                    onChange={(v) => change(p, v)}
                    extra={[{ value: "remove", label: you ? "Leave team" : "Remove" }]}
                  />
                ) : (
                  <span className="share-fixed">{LABEL[p.role]}</span>
                )}
              </li>
            );
          })}
          <PendingInvites invites={data.invites} roleOf={(r) => LABEL[r].toLowerCase()} canManage={canInvite} onChange={load} setError={setError} />
        </ul>
      )}
    </Dialog>
  );
}
