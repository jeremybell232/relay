// Sharing, like Figma: invite people to a team or to one file, change what they can
// do, remove them, and accept or decline invites. Each function takes a query function
// (one transaction) and checks the caller's role itself, like the rest of the server code.
//
// Roles, most able first: owner, admin (all an owner can do but make, change or remove
// owners), editor (edits, comments and annotates). Commenter ("can view") is no longer given:
// the one-member-role migration made those people editors; the canvas still has a
// comment-only mode for people who open a file by its link. Your role in a file is the
// more able of your team role and your role on that file (project_role_of in the
// sharing migration).

import { createHash, randomBytes } from "node:crypto";
import { requestsOn } from "./access-requests.js";
import { notifyJoined } from "./notifications.js";

const fail = (status, message) => Object.assign(new Error(message), { status });
const ID = /^[0-9a-f-]{36}$/;
const ROLES = ["owner", "admin", "editor", "commenter"];
const GRANTABLE = ["owner", "admin", "editor"]; // what invites and role changes can give
const rank = (r) => (r ? ROLES.indexOf(r) : 99); // smaller is more able
const canEdit = (role) => role === "owner" || role === "admin" || role === "editor";
const canManage = (role) => role === "owner" || role === "admin"; // members, their roles, removing them
const sha256hex = (s) => createHash("sha256").update(s).digest("hex");
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Tidies a list of addresses (comma, space or newline separated); throws on a bad one. */
export function parseEmails(input) {
  const list = (Array.isArray(input) ? input : String(input || "").split(/[\s,;]+/)).map((e) => String(e).trim().toLowerCase()).filter(Boolean);
  if (!list.length) throw fail(400, "Add an email address");
  if (list.length > 20) throw fail(400, "Invite up to 20 people at a time");
  const bad = list.find((e) => !EMAIL.test(e) || e.length > 254);
  if (bad) throw fail(400, `“${bad}” isn't an email address`);
  return [...new Set(list)];
}

async function teamRole(q, orgId, userId) {
  if (!ID.test(String(orgId))) throw fail(404, "No such team");
  const [row] = await q("select m.role, o.name from orgs o join memberships m on m.org_id = o.id and m.user_id = $2 where o.id = $1", [orgId, userId]);
  if (!row) throw fail(404, "No such team");
  return row;
}

async function fileAccess(q, projectId, userId) {
  if (!ID.test(String(projectId))) throw fail(404, "No such file");
  const [row] = await q(
    `select project_role_of(p.id, $2) as role, p.org_id, p.name, p.link_access, o.name as team
       from projects p join orgs o on o.id = p.org_id
      where p.id = $1 and p.deleted_at is null`,
    [projectId, userId],
  );
  if (!row?.role) throw fail(404, "No such file");
  return row;
}

// An open invite for each address (renewing an older one's link), with its token.
async function invite(q, { orgId, projectId = null, emails, role, userId }) {
  const out = [];
  for (const email of emails) {
    const token = `rin_${randomBytes(24).toString("base64url")}`;
    const [row] = await q(
      `insert into invites (org_id, project_id, email, role, token_hash, invited_by)
       values ($1, $2, $3, $4, $5, $6)
       on conflict (org_id, coalesce(project_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(email))
         where accepted_at is null and declined_at is null
       do update set role = excluded.role, token_hash = excluded.token_hash, invited_by = excluded.invited_by, created_at = now()
       returning id`,
      [orgId, projectId, email, role, sha256hex(token), userId],
    );
    out.push({ email, status: "invited", inviteId: row.id, token });
  }
  return out;
}

// ---------------------------------------------------------------- teams

/** Who's on a team, and its open invites (for its members). */
export async function teamPeople(q, { orgId, userId }) {
  const me = await teamRole(q, orgId, userId);
  const members = await q(
    `select m.user_id as id, coalesce(nullif(p.name, ''), split_part(p.email, '@', 1)) as name, p.email, m.role, u.last_sign_in_at as "lastSeen"
       from memberships m join profiles p on p.id = m.user_id left join auth.users u on u.id = m.user_id
      where m.org_id = $1
      order by array_position(array['owner','admin','editor','commenter']::org_role[], m.role), lower(coalesce(p.name, p.email))`,
    [orgId],
  );
  const invites = await q(
    `select id, email, role, created_at from invites
      where org_id = $1 and project_id is null and accepted_at is null and declined_at is null
      order by created_at desc`,
    [orgId],
  );
  const [{ link_access: linkAccess }] = await q("select link_access from orgs where id = $1", [orgId]);
  return { team: me.name, role: me.role, linkAccess, members, invites: canEdit(me.role) ? invites : [] };
}

/** Renames a team. Owners and admins can. */
export async function renameTeam(q, { orgId, userId, name }) {
  const me = await teamRole(q, orgId, userId);
  if (!canManage(me.role)) throw fail(403, "Only owners and admins can rename the team");
  const clean = String(name || "").trim().slice(0, 80);
  if (!clean) throw fail(400, "Give the team a name");
  await q("update orgs set name = $2 where id = $1", [orgId, clean]);
  return clean;
}

/** The team's default for who a new file's link is for: "invited" or "view". Owners and admins decide. */
export async function setTeamLinkAccess(q, { orgId, userId, access }) {
  const me = await teamRole(q, orgId, userId);
  if (access !== "invited" && access !== "view") throw fail(400, "Pick who links are for");
  if (!canManage(me.role)) throw fail(403, "Only owners and admins can change the team's file access");
  await q("update orgs set link_access = $2 where id = $1", [orgId, access]);
}

/** Invites people to a team. Anyone who can edit can, as far as their own role: editors invite editors and viewers, admins up to admins, owners anyone. */
export async function inviteToTeam(q, { orgId, userId, emails, role }) {
  const me = await teamRole(q, orgId, userId);
  if (!GRANTABLE.includes(role)) throw fail(400, "Pick what they can do");
  if (!canEdit(me.role)) throw fail(403, "Only people who can edit can invite others");
  if (rank(role) < rank(me.role)) throw fail(403, me.role === "admin" ? "Only owners can invite owners" : "Only owners and admins can invite admins");
  const list = parseEmails(emails);
  const members = new Set((await q("select lower(p.email) as email from memberships m join profiles p on p.id = m.user_id where m.org_id = $1", [orgId])).map((r) => r.email));
  const already = list.filter((e) => members.has(e)).map((email) => ({ email, status: "member" }));
  const sent = await invite(q, { orgId, emails: list.filter((e) => !members.has(e)), role, userId });
  return { team: me.name, results: [...already, ...sent] };
}

/** Changes a member's role (owners and admins; only owners touch owners); a team always keeps an owner. */
export async function setTeamRole(q, { orgId, userId, memberId, role }) {
  const me = await teamRole(q, orgId, userId);
  if (!canManage(me.role)) throw fail(403, "Only owners and admins can change what people can do");
  if (!GRANTABLE.includes(role)) throw fail(400, "Pick what they can do");
  const [them] = await q("select role from memberships where org_id = $1 and user_id = $2 for update", [orgId, memberId]);
  if (!them) throw fail(404, "They aren't on this team");
  if (me.role !== "owner" && (them.role === "owner" || role === "owner")) throw fail(403, "Only owners can make, change or remove owners");
  if (them.role === "owner" && role !== "owner") await keepAnOwner(q, orgId);
  await q("update memberships set role = $3 where org_id = $1 and user_id = $2", [orgId, memberId, role]);
}

/** Removes someone from a team (owners and admins; only owners remove owners), or leaves it (anyone). */
export async function removeFromTeam(q, { orgId, userId, memberId }) {
  const me = await teamRole(q, orgId, userId);
  if (memberId !== userId && !canManage(me.role)) throw fail(403, "Only owners and admins can remove people");
  const [them] = await q("select role from memberships where org_id = $1 and user_id = $2 for update", [orgId, memberId]);
  if (!them) throw fail(404, "They aren't on this team");
  if (memberId !== userId && them.role === "owner" && me.role !== "owner") throw fail(403, "Only owners can make, change or remove owners");
  if (them.role === "owner") await keepAnOwner(q, orgId);
  await q("delete from memberships where org_id = $1 and user_id = $2", [orgId, memberId]);
}

async function keepAnOwner(q, orgId) {
  const [{ n }] = await q("select count(*)::int as n from memberships where org_id = $1 and role = 'owner'", [orgId]);
  if (n < 2) throw fail(409, "A team needs an owner. Make someone else an owner first.");
}

// ---------------------------------------------------------------- files

/**
 * Notes that these people belong in a file's Share dialog: they've opened it, or were added
 * to it (a teammate already had access, so there's no invite to show for it). Their own
 * place in the file, if they have one, stays.
 */
export async function noteInFile(q, { projectId, userIds }) {
  await q("insert into user_project_prefs (user_id, project_id) select id, $1 from unnest($2::uuid[]) as id on conflict do nothing", [projectId, userIds]);
}

/**
 * The people in a file: those invited to it, and from its team only who made it, has
 * opened it or was added. (Everyone on the team can still open it; the dialog says so.)
 */
export async function fileAccessList(q, { projectId, userId }) {
  const f = await fileAccess(q, projectId, userId);
  const team = await q(
    `select m.user_id as id, coalesce(nullif(p.name, ''), split_part(p.email, '@', 1)) as name, p.email, m.role
       from memberships m join profiles p on p.id = m.user_id
      where m.org_id = $1 and (
        m.user_id = $3
        or exists (select 1 from user_project_prefs v where v.project_id = $2 and v.user_id = m.user_id)
        or exists (select 1 from project_members pm where pm.project_id = $2 and pm.user_id = m.user_id)
        or exists (select 1 from projects pr where pr.id = $2 and pr.created_by = m.user_id))`,
    [f.org_id, projectId, userId],
  );
  const guests = await q(
    `select pm.user_id as id, coalesce(nullif(p.name, ''), split_part(p.email, '@', 1)) as name, p.email, pm.role
       from project_members pm join profiles p on p.id = pm.user_id where pm.project_id = $1`,
    [projectId],
  );
  // Everyone once, with their more able role; "via" says where it comes from.
  const people = new Map();
  for (const m of team) people.set(m.id, { ...m, via: "team" });
  for (const g of guests) {
    const t = people.get(g.id);
    if (!t || rank(g.role) < rank(t.role)) people.set(g.id, { ...g, via: "file", teamRole: t?.role || null });
    else t.fileRole = g.role;
  }
  const invites = canEdit(f.role)
    ? await q(
        `select id, email, role, created_at from invites
          where project_id = $1 and accepted_at is null and declined_at is null order by created_at desc`,
        [projectId],
      )
    : [];
  const list = [...people.values()].sort((a, b) => rank(a.role) - rank(b.role) || a.name.localeCompare(b.name));
  return { file: f.name, team: f.team, orgId: f.org_id, role: f.role, linkAccess: f.link_access, people: list, invites, requests: canEdit(f.role) ? await requestsOn(q, projectId) : [] };
}

/** Who the file's link opens it for: "invited" (people with access) or "view" (anyone, to view). Editors decide. */
export async function setLinkAccess(q, { projectId, userId, access }) {
  const f = await fileAccess(q, projectId, userId);
  if (access !== "invited" && access !== "view") throw fail(400, "Pick who the link is for");
  if (!canEdit(f.role)) throw fail(403, "Only people who can edit this file can change who its link is for");
  await q("update projects set link_access = $2 where id = $1", [projectId, access]);
}

/** Invites people to one file, as editors or viewers. Anyone who can edit it can. */
export async function inviteToFile(q, { projectId, userId, emails, role }) {
  const f = await fileAccess(q, projectId, userId);
  if (role !== "editor") throw fail(400, "Pick what they can do");
  if (!canEdit(f.role)) throw fail(403, "Only people who can edit this file can share it");
  const list = parseEmails(emails);
  const able = await q(
    `select p.id, lower(p.email) as email, project_role_of($1, p.id) as role from profiles p where lower(p.email) = any($2::text[])`,
    [projectId, list],
  );
  const has = new Map(able.filter((r) => r.role && rank(r.role) <= rank(role)).map((r) => [r.email, r.id]));
  await noteInFile(q, { projectId, userIds: [...has.values()] });
  const already = list.filter((e) => has.has(e)).map((email) => ({ email, status: "member" }));
  const sent = await invite(q, { orgId: f.org_id, projectId, emails: list.filter((e) => !has.has(e)), role, userId });
  return { file: f.name, results: [...already, ...sent] };
}

/**
 * Changes what someone invited to a file can do, or removes them (role null). Editors
 * of the file can; anyone can remove themselves. Team members' own access comes from
 * the team and is changed there.
 */
export async function setFileRole(q, { projectId, userId, memberId, role }) {
  const f = await fileAccess(q, projectId, userId);
  if (role != null && role !== "editor") throw fail(400, "Pick what they can do");
  if (!(memberId === userId && role == null) && !canEdit(f.role)) throw fail(403, "Only people who can edit this file can change who it's shared with");
  const [row] = await q("select role from project_members where project_id = $1 and user_id = $2", [projectId, memberId]);
  if (!row) throw fail(404, "Their access comes from the team. Change it in the team's members.");
  if (role == null) await q("delete from project_members where project_id = $1 and user_id = $2", [projectId, memberId]);
  else await q("update project_members set role = $3 where project_id = $1 and user_id = $2", [projectId, memberId, role]);
}

// ---------------------------------------------------------------- invites

/** Takes back an open invite (anyone who can edit where it's to). */
export async function cancelInvite(q, { inviteId, userId }) {
  if (!ID.test(String(inviteId))) throw fail(404, "No such invite");
  const [inv] = await q("select org_id, project_id from invites where id = $1 and accepted_at is null and declined_at is null", [inviteId]);
  if (!inv) throw fail(404, "No such invite");
  const role = inv.project_id ? (await fileAccess(q, inv.project_id, userId)).role : (await teamRole(q, inv.org_id, userId)).role;
  if (!canEdit(role)) throw fail(403, "Only people who can edit can take back invites");
  await q("delete from invites where id = $1", [inviteId]);
}

/** A fresh link for an open invite (the old one stops working). */
export async function renewInviteLink(q, { inviteId, userId }) {
  if (!ID.test(String(inviteId))) throw fail(404, "No such invite");
  const [inv] = await q("select org_id, project_id, email, role from invites where id = $1 and accepted_at is null and declined_at is null", [inviteId]);
  if (!inv) throw fail(404, "No such invite");
  const role = inv.project_id ? (await fileAccess(q, inv.project_id, userId)).role : (await teamRole(q, inv.org_id, userId)).role;
  if (!canEdit(role)) throw fail(403, "Only people who can edit can share invites");
  const token = `rin_${randomBytes(24).toString("base64url")}`;
  await q("update invites set token_hash = $2 where id = $1", [inviteId, sha256hex(token)]);
  return { email: inv.email, token };
}

const INVITE = `select i.id, i.email, i.role, i.org_id, i.project_id, i.accepted_at, i.declined_at, i.created_at,
                       o.name as team, pr.name as file, coalesce(nullif(p.name, ''), split_part(p.email, '@', 1)) as invited_by
                  from invites i join orgs o on o.id = i.org_id
                  left join projects pr on pr.id = i.project_id
                  left join profiles p on p.id = i.invited_by`;

/** An invite by its link's token (or null). */
export async function inviteByToken(q, token) {
  if (typeof token !== "string" || !token.startsWith("rin_")) return null;
  const [row] = await q(`${INVITE} where i.token_hash = $1`, [sha256hex(token)]);
  return row || null;
}

/** Open invites to this address (shown on the projects page). */
export async function invitesFor(q, email) {
  if (!email) return [];
  return q(`${INVITE} where lower(i.email) = lower($1) and i.accepted_at is null and i.declined_at is null and (i.project_id is null or pr.deleted_at is null) order by i.created_at desc`, [email]);
}

/**
 * Accepts an invite: you join the team, or get the file. Only the address it was sent
 * to can, so a forwarded link doesn't let someone else in. Returns where to go.
 */
export async function acceptInvite(q, { inviteId, userId }) {
  const inv = await openInviteFor(q, inviteId, userId);
  if (inv.project_id) {
    await q(
      `insert into project_members (project_id, user_id, role, invited_by) values ($1, $2, $3, $4)
       on conflict (project_id, user_id) do update set role = least(project_members.role, excluded.role)`,
      [inv.project_id, userId, inv.role, inv.invited_by],
    );
  } else {
    await q(
      `insert into memberships (org_id, user_id, role) values ($1, $2, $3)
       on conflict (org_id, user_id) do update set role = least(memberships.role, excluded.role)`,
      [inv.org_id, userId, inv.role],
    );
  }
  await q("update invites set accepted_at = now() where id = $1", [inv.id]);
  await notifyJoined(q, { invite: inv, userId });
  return inv.project_id ? { projectId: inv.project_id } : { orgId: inv.org_id };
}

export async function declineInvite(q, { inviteId, userId }) {
  const inv = await openInviteFor(q, inviteId, userId);
  await q("update invites set declined_at = now() where id = $1", [inv.id]);
}

async function openInviteFor(q, inviteId, userId) {
  if (!ID.test(String(inviteId))) throw fail(404, "No such invite");
  const [inv] = await q("select * from invites where id = $1 for update", [inviteId]);
  if (!inv || inv.declined_at) throw fail(404, "That invite isn't open any more");
  if (inv.accepted_at) throw fail(409, "That invite has already been accepted");
  const [me] = await q("select email from profiles where id = $1", [userId]);
  if (String(me?.email || "").toLowerCase() !== inv.email.toLowerCase()) throw fail(403, `This invite was sent to ${inv.email}. Sign in with that address to accept it.`);
  if (inv.project_id) {
    const [p] = await q("select deleted_at from projects where id = $1", [inv.project_id]);
    if (!p || p.deleted_at) throw fail(404, "That file has been deleted");
  }
  return inv;
}
