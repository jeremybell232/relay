import { redirect } from "next/navigation";
import { supabaseForUser } from "@/lib/supabase/server";
import { thumbsFor } from "@/lib/project-thumb";
import { Dashboard, type DashProject, type DashTeam } from "./dashboard";

export default async function Projects() {
  const supabase = await supabaseForUser();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login?next=/projects");
  // Row-level security: only teams you're in, and their projects.
  const [{ data: orgs }, { data: projects }, { data: profile }] = await Promise.all([
    supabase.from("orgs").select("id, name, memberships!inner(role)").eq("memberships.user_id", auth.user.id).order("created_at"),
    supabase.from("projects").select("id, name, org_id, updated_at, deleted_at, state").order("updated_at", { ascending: false }),
    supabase.from("profiles").select("name").eq("id", auth.user.id).maybeSingle(),
  ]);
  const thumbs = await thumbsFor(supabase, projects || []);

  const teams: DashTeam[] = (orgs || []).map((o: any) => ({ id: o.id, name: o.name, role: o.memberships[0]?.role }));
  const teamName = new Map(teams.map((t) => [t.id, t.name]));
  const list: DashProject[] = (projects || []).map((p) => ({
    id: p.id,
    name: p.name,
    teamId: p.org_id,
    team: teamName.get(p.org_id) || "",
    updatedAt: p.updated_at,
    deletedAt: p.deleted_at,
    thumb: thumbs.get(p.id) ?? null,
  }));

  const meta = auth.user.user_metadata || {};
  const name = profile?.name || meta.full_name || meta.name || auth.user.email?.split("@")[0] || "You";

  return <Dashboard user={{ name, email: auth.user.email || "" }} teams={teams} projects={list} />;
}
