"use server";
import { supabaseForUser } from "@/lib/supabase/server";
import { db } from "@/lib/db";
import { canEdit, projectRole } from "@/lib/access";
import { createProject } from "@/app/projects/actions";
import { cleanOrigin, createCaptureToken } from "@relay/server/capture-tokens.js";

// "New project" in the window: an empty file at the top of a team's files.
export async function newProject(org: string, name: string): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const form = new FormData();
  form.set("org", String(org));
  form.set("name", String(name));
  try {
    const id = await createProject(form); // row-level security: the team's editors only
    return id ? { ok: true, id } : { ok: false, error: "Give it a name." };
  } catch (e) {
    console.error(e);
    return { ok: false, error: "Couldn't make the project. Try again." };
  }
}

export type Connection = { token: string; project: { id: string; name: string }; expiresAt: string };
export type ConnectResult = { ok: true; connection: Connection; origin: string } | { ok: false; error: string } | null;

// "Allow": a capture token for that website and project, handed back to the popup,
// which passes it to the page that opened it (and only to that website).
export async function connect(_prev: ConnectResult, form: FormData): Promise<ConnectResult> {
  const origin = cleanOrigin(form.get("origin"));
  const projectId = String(form.get("project") || "");
  if (!origin) return { ok: false, error: "That isn't a website relay can connect to." };
  const { data } = await (await supabaseForUser()).auth.getUser();
  if (!data.user) return { ok: false, error: "You've been signed out. Reload and sign in again." };
  try {
    const { role } = await projectRole(projectId, data.user.id);
    if (!canEdit(role)) return { ok: false, error: "You can only comment on that project, not add snapshots." };
  } catch {
    return { ok: false, error: "Pick a project." };
  }
  const [p] = await db.q("select name from projects where id = $1", [projectId]);
  const { token, expiresAt } = await createCaptureToken(db.q, { userId: data.user.id, projectId, origin });
  return { ok: true, origin, connection: { token, expiresAt, project: { id: projectId, name: p.name } } };
}
