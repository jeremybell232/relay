"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { supabaseForUser } from "@/lib/supabase/server";
import { db } from "@/lib/db";
import { endOthers, startAdding, switchTo, switchToNext } from "@/lib/accounts";
import { revokeUserCaptureTokens } from "@relay/server/capture-tokens.js";
import { deleteProjectForever, duplicateProject, renameProject, trashProject } from "@relay/server/project-files.js";
import * as folders from "@relay/server/folders.js";

const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 36) || "team";

// Returns the new team's id, so the page can switch to it.
export async function createTeam(form: FormData): Promise<string | null> {
  const name = String(form.get("name") || "").trim().slice(0, 80);
  if (!name) return null;
  const supabase = await supabaseForUser();
  const suffix = Math.random().toString(36).slice(2, 6);
  const { data, error } = await supabase.rpc("create_org", { org_name: name, org_slug: `${slugify(name)}-${suffix}` });
  if (error) throw new Error(error.message);
  revalidatePath("/projects");
  return (data as any)?.id ?? null;
}

// Returns the new project's id; the page then opens it with a full page load. (A
// redirect here would switch pages inside the app, and the canvas page's inline theme
// script only runs on a real load: React refuses it, and the theme could flash.)
export async function createProject(form: FormData): Promise<string | null> {
  const name = String(form.get("name") || "").trim().slice(0, 120);
  const orgId = String(form.get("org") || "");
  const folder = String(form.get("folder") || "") || null; // of the same team: the database checks
  if (!name || !orgId) return null;
  const supabase = await supabaseForUser();
  const { data: user } = await supabase.auth.getUser();
  // Row-level security checks you're an editor or owner of the team.
  const { data, error } = await supabase.from("projects").insert({ org_id: orgId, folder_id: folder, name, created_by: user.user?.id }).select("id").single();
  if (error) throw new Error(error.message);
  return data.id;
}

// Signs out everywhere, and disconnects the toolbars and extension too: their capture
// tokens are separate from the session, so they would otherwise keep snapping.
// Signs this account out, and carries on as the next one signed in here, if any.
export async function signOut() {
  const supabase = await supabaseForUser();
  const { data } = await supabase.auth.getUser();
  if (data.user) await revokeUserCaptureTokens(db.q, data.user.id).catch((e) => console.warn("[relay] couldn't revoke capture tokens", e));
  await supabase.auth.signOut();
  redirect(data.user && (await switchToNext(data.user.id)) ? "/projects" : "/login");
}

export async function signOutAll() {
  const supabase = await supabaseForUser();
  const { data } = await supabase.auth.getUser();
  const ids = await endOthers(data.user?.id ?? "");
  if (data.user) ids.push(data.user.id);
  for (const id of ids) await revokeUserCaptureTokens(db.q, id).catch((e) => console.warn("[relay] couldn't revoke capture tokens", e));
  await supabase.auth.signOut();
  redirect("/login");
}

// The account menu: sign in to another account as well, or switch to one (see
// lib/accounts.ts). Both return where to go; the page then loads it afresh, so nothing
// of the other account's is left on it.
export async function addAccount(): Promise<string> {
  await startAdding();
  return "/login";
}
export async function switchAccount(id: string): Promise<string> {
  if (await switchTo(String(id))) return "/projects";
  await startAdding();
  return `/login?error=${encodeURIComponent("That account was signed out. Sign in to it again.")}`;
}

// Right-click on a file: duplicate, delete (to the trash), restore, delete for good.
// Each returns an error message for the page to show, or null.
async function asUser<T>(fn: (userId: string) => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: string }> {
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
export const duplicateFile = async (projectId: string) => asUser((userId) => db.tx((q) => duplicateProject(q, { projectId, userId })));
export const trashFile = async (projectId: string) => asUser((userId) => db.tx((q) => trashProject(q, { projectId, userId })));
export const restoreFile = async (projectId: string) => asUser((userId) => db.tx((q) => trashProject(q, { projectId, userId, restore: true })));
export const deleteFileForever = async (projectId: string) => asUser((userId) => db.tx((q) => deleteProjectForever(q, { projectId, userId })));
export const renameFile = async (projectId: string, name: string) => asUser((userId) => db.tx((q) => renameProject(q, { projectId, userId, name })));

// Folders, and files pinned to your sidebar (packages/server/src/folders.js).
export const createFolder = async (orgId: string, parentId: string | null, name: string) => asUser((userId) => db.tx((q) => folders.createFolder(q, { orgId, parentId, userId, name })));
export const renameFolder = async (folderId: string, name: string) => asUser((userId) => db.tx((q) => folders.renameFolder(q, { folderId, userId, name })));
export const moveFolder = async (folderId: string, parentId: string | null) => asUser((userId) => db.tx((q) => folders.moveFolder(q, { folderId, parentId, userId })));
export const deleteFolder = async (folderId: string) => asUser((userId) => db.tx((q) => folders.deleteFolder(q, { folderId, userId })));
export const moveFile = async (projectId: string, folderId: string | null) => asUser((userId) => db.tx((q) => folders.moveProject(q, { projectId, folderId, userId })));
export const pinFile = async (projectId: string, on: boolean) => asUser((userId) => db.tx((q) => folders.pinProject(q, { projectId, userId, on: !!on })));
// A file shared with you, off your projects page (you keep your access), or back on it.
export const hideFile = async (projectId: string, on: boolean) => asUser((userId) => db.tx((q) => folders.hideProject(q, { projectId, userId, on: !!on })));

// The account menu's "Comment emails" switch: whether you get emails about new
// comments and replies (lib/comment-emails.ts).
export async function setCommentEmails(on: boolean): Promise<boolean> {
  const supabase = await supabaseForUser();
  const { data } = await supabase.auth.getUser();
  if (!data.user) return false;
  await db.q("update profiles set comment_emails = $2 where id = $1", [data.user.id, !!on]);
  return true;
}

// Your name, as everyone sees it: on comments, in the emails relay sends, in teams and
// in Share. Returns the name as saved, or null if there was nothing to save.
export async function setMyName(value: string): Promise<string | null> {
  const name = String(value ?? "").replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim().slice(0, 60).trim();
  if (!name) return null;
  const supabase = await supabaseForUser();
  const { data } = await supabase.auth.getUser();
  if (!data.user) return null;
  await db.q("update profiles set name = $2 where id = $1", [data.user.id, name]);
  revalidatePath("/projects");
  return name;
}
