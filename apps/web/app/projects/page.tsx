import { otherAccounts } from "@/lib/accounts";
import { redirect } from "next/navigation";
import { supabaseForUser } from "@/lib/supabase/server";
import { thumbsFor } from "@/lib/project-thumb";
import { db } from "@/lib/db";
import { invitesFor } from "@relay/server/sharing.js";
import { hiddenProjects, organization } from "@relay/server/folders.js";
import { Dashboard, type DashFolder, type DashInvite, type DashProject, type DashTeam } from "./dashboard";

export default async function Projects() {
  const supabase = await supabaseForUser();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login?next=/projects");
  // Row-level security: only teams you're in, and their projects.
  const [{ data: orgs }, { data: projects }, { data: profile }] = await Promise.all([
    supabase.from("orgs").select("id, name, memberships!inner(role)").eq("memberships.user_id", auth.user.id).order("created_at"),
    supabase.from("projects").select("id, name, org_id, updated_at, deleted_at, state").order("updated_at", { ascending: false }),
    supabase.from("profiles").select("name, comment_emails").eq("id", auth.user.id).maybeSingle(),
  ]);
  // Row-level security: files shared with you on their own come too, with their team's name.
  const [thumbs, { data: shares }, { data: allTeams }, invites, org, hidden] = await Promise.all([
    thumbsFor(supabase, projects || []),
    supabase.from("project_members").select("project_id, role").eq("user_id", auth.user.id),
    supabase.from("orgs").select("id, name"),
    invitesFor(db.q, auth.user.email),
    organization(db.q, auth.user.id),
    hiddenProjects(db.q, auth.user.id).catch((): string[] => []),
  ]);

  const teams: DashTeam[] = (orgs || []).map((o: any) => ({ id: o.id, name: o.name, role: o.memberships[0]?.role }));
  const teamName = new Map((allTeams || []).map((t) => [t.id, t.name]));
  const teamRole = new Map(teams.map((t) => [t.id, t.role]));
  const fileRole = new Map((shares || []).map((s) => [s.project_id, s.role]));
  const ORDER = ["owner", "admin", "editor", "commenter"];
  const better = (a?: string, b?: string) => (!a ? b : !b ? a : ORDER.indexOf(a) <= ORDER.indexOf(b) ? a : b);
  const list: DashProject[] = (projects || []).map((p) => ({
    id: p.id,
    name: p.name,
    teamId: p.org_id,
    team: teamName.get(p.org_id) || "",
    role: (better(teamRole.get(p.org_id), fileRole.get(p.id)) || "commenter") as DashProject["role"],
    shared: !teamRole.has(p.org_id),
    updatedAt: p.updated_at,
    deletedAt: p.deleted_at,
    thumb: thumbs.get(p.id) ?? null,
    folderId: org.folderOf[p.id] ?? null,
  })).filter((p) => !(p.shared && (p.deletedAt || hidden.includes(p.id)))); // a shared file in its team's trash is just gone, and so is one you've removed from view

  const meta = auth.user.user_metadata || {};
  const name = profile?.name || meta.full_name || meta.name || auth.user.email?.split("@")[0] || "You";

  const others = await otherAccounts(auth.user.id);
  const incoming: DashInvite[] = invites.map((i: any) => ({ id: i.id, role: i.role, team: i.team, file: i.file, by: i.invited_by }));

  const folders: DashFolder[] = org.folders.map((f: any) => ({ id: f.id, name: f.name, teamId: f.org_id, parentId: f.parent_id, createdAt: new Date(f.created_at).toISOString() }));

  return <Dashboard folders={folders} pins={org.pins} others={others} user={{ id: auth.user.id, name, email: auth.user.email || "", commentEmails: profile?.comment_emails !== false }} teams={teams} projects={list} invites={incoming} />;
}
