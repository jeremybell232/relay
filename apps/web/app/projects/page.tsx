import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { supabaseForUser } from "@/lib/supabase/server";
import { Dashboard, type DashProject, type DashTeam, type Thumb } from "./dashboard";

// How many snapshots a project's preview draws at most (each is a full picture).
const THUMB_MAX = 16;

// A project's preview: its first page, as the canvas lays it out, scaled to fit.
function thumbOf(projectId: string, state: any, snaps: any[]): Thumb | null {
  const pages = Object.values(state?.pages || {}).filter((p: any) => !p.deleted) as any[];
  if (!pages.length) return null;
  pages.sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0));
  const byId = new Map(snaps.map((s) => [s.id, s]));
  const placed = (Object.values(state?.placements || {}) as any[])
    .filter((p) => !p.deleted && p.pageId === pages[0].id && byId.has(p.id))
    .map((p) => {
      const s = byId.get(p.id);
      const m = s.meta || {};
      const w = m.viewport?.w || 1280;
      const h = m.pageHeight || m.docHeight || m.viewport?.h || 800;
      const src = s.picture_sha && m.preview?.v ? `/api/projects/${projectId}/pictures/${encodeURIComponent(s.id)}?v=${m.preview.v}` : null;
      return { x: p.x, y: p.y, w, h, src };
    })
    .sort((a, b) => a.y - b.y || a.x - b.x)
    .slice(0, THUMB_MAX);
  if (!placed.length) return null;
  const x0 = Math.min(...placed.map((p) => p.x));
  const y0 = Math.min(...placed.map((p) => p.y));
  const w = Math.max(...placed.map((p) => p.x + p.w)) - x0;
  const h = Math.max(...placed.map((p) => p.y + p.h)) - y0;
  return { w, h, items: placed.map((p) => ({ ...p, x: p.x - x0, y: p.y - y0 })) };
}

export default async function Projects() {
  const supabase = await supabaseForUser();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login?next=/projects");
  // Row-level security: only teams you're in, and their projects.
  const [{ data: orgs }, { data: projects }, { data: profile }] = await Promise.all([
    supabase.from("orgs").select("id, name, memberships!inner(role)").eq("memberships.user_id", auth.user.id).order("created_at"),
    supabase.from("projects").select("id, name, org_id, updated_at, state").order("updated_at", { ascending: false }),
    supabase.from("profiles").select("name").eq("id", auth.user.id).maybeSingle(),
  ]);
  const ids = (projects || []).map((p) => p.id);
  const { data: snaps } = ids.length
    ? await supabase.from("snapshots").select("project_id, id, meta, picture_sha").in("project_id", ids).is("deleted_at", null)
    : { data: [] as any[] };
  const snapsBy = new Map<string, any[]>();
  for (const s of snaps || []) snapsBy.set(s.project_id, [...(snapsBy.get(s.project_id) || []), s]);

  const teams: DashTeam[] = (orgs || []).map((o: any) => ({ id: o.id, name: o.name, role: o.memberships[0]?.role }));
  const teamName = new Map(teams.map((t) => [t.id, t.name]));
  const list: DashProject[] = (projects || []).map((p) => ({
    id: p.id,
    name: p.name,
    teamId: p.org_id,
    team: teamName.get(p.org_id) || "",
    updatedAt: p.updated_at,
    thumb: thumbOf(p.id, p.state, snapsBy.get(p.id) || []),
  }));

  const meta = auth.user.user_metadata || {};
  const name = profile?.name || meta.full_name || meta.name || auth.user.email?.split("@")[0] || "You";
  const h = await headers();
  const here = `${h.get("x-forwarded-proto") || "https"}://${h.get("host")}`;

  return <Dashboard user={{ name, email: auth.user.email || "" }} teams={teams} projects={list} origin={here} />;
}
