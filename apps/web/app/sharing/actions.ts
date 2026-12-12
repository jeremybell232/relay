"use server";
import { headers } from "next/headers";
import { after } from "next/server";
import { revalidatePath } from "next/cache";
import { supabaseForUser } from "@/lib/supabase/server";
import { db } from "@/lib/db";
import { sendInviteEmail } from "@/lib/email";
import { emailGranted, emailRequest } from "@/lib/access-emails";
import * as requests from "@relay/server/access-requests.js";
import * as sharing from "@relay/server/sharing.js";

// Sharing, from the projects page and the canvas: team members and file access. The
// rules are in packages/server/src/sharing.js.

export type Result<T> = { ok: true; value: T } | { ok: false; error: string };
export type Invited = { email: string; status: "invited" | "member"; inviteId?: string; link?: string; emailed?: boolean };

async function asUser<T>(fn: (userId: string) => Promise<T>): Promise<Result<T>> {
  const supabase = await supabaseForUser();
  const { data } = await supabase.auth.getUser();
  if (!data.user) return { ok: false, error: "Sign in again" };
  try {
    const value = await fn(data.user.id);
    revalidatePath("/projects");
    return { ok: true, value };
  } catch (e: any) {
    if (!e?.status) console.error(e);
    return { ok: false, error: e?.status ? e.message : "Something went wrong" };
  }
}

const origin = async () => {
  const h = await headers();
  return `${h.get("x-forwarded-proto") || "https"}://${h.get("x-forwarded-host") || h.get("host")}`;
};
const ROLE_TEXT: Record<string, string> = { owner: "own it", editor: "can edit", commenter: "can view" };

// Links for the new invites, and emails where they're set up.
async function deliver(userId: string, results: any[], what: string, role: string): Promise<Invited[]> {
  const base = await origin();
  const [me] = await db.q("select coalesce(nullif(name, ''), email) as name from profiles where id = $1", [userId]);
  return Promise.all(
    results.map(async (r) => {
      if (r.status !== "invited") return { email: r.email, status: r.status };
      const link = `${base}/invite/${r.token}`;
      const emailed = await sendInviteEmail(r.email, { from: me?.name || "Someone", what, role: ROLE_TEXT[role], link });
      return { email: r.email, status: "invited", inviteId: r.inviteId, link, emailed };
    }),
  );
}

export const teamPeople = async (orgId: string) => asUser((userId) => db.tx((q) => sharing.teamPeople(q, { orgId, userId })));
export const inviteToTeam = async (orgId: string, emails: string, role: string) =>
  asUser(async (userId) => {
    const { team, results } = await db.tx((q) => sharing.inviteToTeam(q, { orgId, userId, emails, role }));
    return deliver(userId, results, `the ${team} team`, role);
  });
export const setTeamRole = async (orgId: string, memberId: string, role: string) => asUser((userId) => db.tx((q) => sharing.setTeamRole(q, { orgId, userId, memberId, role })));
export const removeFromTeam = async (orgId: string, memberId: string) => asUser((userId) => db.tx((q) => sharing.removeFromTeam(q, { orgId, userId, memberId })));

export const renameTeam = async (orgId: string, name: string) => asUser((userId) => db.tx((q) => sharing.renameTeam(q, { orgId, userId, name })));
export const setTeamLinkAccess = async (orgId: string, access: "invited" | "view") =>
  asUser((userId) => db.tx((q) => sharing.setTeamLinkAccess(q, { orgId, userId, access })));

export const fileAccess = async (projectId: string) => asUser((userId) => db.tx((q) => sharing.fileAccessList(q, { projectId, userId })));
export const inviteToFile = async (projectId: string, emails: string, role: string) =>
  asUser(async (userId) => {
    const { file, results } = await db.tx((q) => sharing.inviteToFile(q, { projectId, userId, emails, role }));
    return deliver(userId, results, `“${file}”`, role);
  });
export const setFileRole = async (projectId: string, memberId: string, role: string | null) =>
  asUser((userId) => db.tx((q) => sharing.setFileRole(q, { projectId, userId, memberId, role })));

export const setLinkAccess = async (projectId: string, access: "invited" | "view") =>
  asUser((userId) => db.tx((q) => sharing.setLinkAccess(q, { projectId, userId, access })));
export const cancelInvite = async (inviteId: string) => asUser((userId) => db.tx((q) => sharing.cancelInvite(q, { inviteId, userId })));
export const inviteLink = async (inviteId: string) =>
  asUser(async (userId) => {
    const { token } = await db.tx((q) => sharing.renewInviteLink(q, { inviteId, userId }));
    return `${await origin()}/invite/${token}`;
  });
export const acceptInvite = async (inviteId: string) => asUser((userId) => db.tx((q) => sharing.acceptInvite(q, { inviteId, userId })));
export const declineInvite = async (inviteId: string) => asUser((userId) => db.tx((q) => sharing.declineInvite(q, { inviteId, userId })));

// Asking for access to a file you can't open, and answering (packages/server/src/access-requests.js).
export const requestAccess = async (projectId: string) =>
  asUser(async (userId) => {
    const r = await db.tx((q) => requests.requestAccess(q, { projectId, userId }));
    const link = `${await origin()}/p/${projectId}?share`;
    if (r) after(() => emailRequest(r, link));
  });
export const answerRequest = async (requestId: string, yes: boolean) =>
  asUser(async (userId) => {
    const r = await db.tx((q) => requests.answerRequest(q, { requestId, userId, yes: yes === true }));
    const link = `${await origin()}/p/${r.projectId}`;
    if (r.granted && r.email) after(() => emailGranted(r, link));
  });
// Whether you can open a file now (the page that says you can't checks).
export async function canOpen(projectId: string): Promise<boolean> {
  const supabase = await supabaseForUser();
  const { data } = await supabase.auth.getUser();
  if (!data.user || !/^[0-9a-f-]{36}$/.test(projectId)) return false;
  const [p] = await db.q("select link_access, project_role_of(id, $2) as role from projects where id = $1 and deleted_at is null", [projectId, data.user.id]);
  return !!p && (!!p.role || p.link_access === "view");
}
