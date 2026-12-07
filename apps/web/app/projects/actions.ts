"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { supabaseForUser } from "@/lib/supabase/server";
import { db } from "@/lib/db";
import { revokeUserCaptureTokens } from "@relay/server/capture-tokens.js";

const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 36) || "team";

export async function createTeam(form: FormData) {
  const name = String(form.get("name") || "").trim().slice(0, 80);
  if (!name) return;
  const supabase = await supabaseForUser();
  const suffix = Math.random().toString(36).slice(2, 6);
  const { error } = await supabase.rpc("create_org", { org_name: name, org_slug: `${slugify(name)}-${suffix}` });
  if (error) throw new Error(error.message);
  revalidatePath("/projects");
}

// Returns the new project's id; the page then opens it with a full page load. (A
// redirect here would switch pages inside the app, and the canvas page's inline theme
// script only runs on a real load: React refuses it, and the theme could flash.)
export async function createProject(form: FormData): Promise<string | null> {
  const name = String(form.get("name") || "").trim().slice(0, 120);
  const orgId = String(form.get("org") || "");
  if (!name || !orgId) return null;
  const supabase = await supabaseForUser();
  const { data: user } = await supabase.auth.getUser();
  // Row-level security checks you're an editor or owner of the team.
  const { data, error } = await supabase.from("projects").insert({ org_id: orgId, name, created_by: user.user?.id }).select("id").single();
  if (error) throw new Error(error.message);
  return data.id;
}

// Signs out everywhere, and disconnects the toolbars and extension too: their capture
// tokens are separate from the session, so they would otherwise keep snapping.
export async function signOut() {
  const supabase = await supabaseForUser();
  const { data } = await supabase.auth.getUser();
  if (data.user) await revokeUserCaptureTokens(db.q, data.user.id).catch((e) => console.warn("[relay] couldn't revoke capture tokens", e));
  await supabase.auth.signOut();
  redirect("/login");
}
