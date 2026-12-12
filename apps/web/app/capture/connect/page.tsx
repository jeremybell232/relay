import { redirect } from "next/navigation";
import { supabaseForUser } from "@/lib/supabase/server";
import { cleanOrigin, isExtension } from "@relay/server/capture-tokens.js";
import { thumbsFor } from "@/lib/project-thumb";
import { db } from "@/lib/db";
import { organization } from "@relay/server/folders.js";
import { ConnectForm } from "./connect-form";

export const metadata = { title: "Connect relay" };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

// Opened by the relay toolbar on a website (client/relay.js, cloud mode): pick the
// project its snapshots go to.
export default async function Connect({ searchParams }: Props) {
  const q = await searchParams;
  const origin = cleanOrigin(typeof q.origin === "string" ? q.origin : "");
  const wanted = typeof q.project === "string" ? q.project : null;
  if (!origin)
    return (
      <main className="shell" style={{ maxWidth: 440 }}>
        <h1>That link isn't complete</h1>
        <p className="muted">Click Connect in the relay toolbar again.</p>
      </main>
    );
  const supabase = await supabaseForUser();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) {
    const here = `/capture/connect?${new URLSearchParams({ origin, ...(wanted ? { project: wanted } : {}) })}`;
    redirect(`/login?next=${encodeURIComponent(here)}`);
  }
  // Files you can snap into: your teams' (as an editor or owner) and files shared with
  // you to edit. Row-level security shows only what you can open; the role decides.
  const [{ data: rows }, { data: orgs }, { data: memberships }, folders] = await Promise.all([
    supabase.from("projects").select("id, name, org_id, state, updated_at").is("deleted_at", null).order("updated_at", { ascending: false }),
    supabase.from("orgs").select("id, name").order("created_at"),
    supabase.from("memberships").select("org_id, role").eq("user_id", auth.user.id),
    organization(db.q, auth.user.id),
  ]);
  const roles = new Map<string, string>(
    (await db.q("select id, project_role_of(id, $2) as role from projects where id = any($1::uuid[])", [(rows || []).map((p) => p.id), auth.user.id])).map((r: any) => [r.id, r.role]),
  );
  const edits = (role?: string) => ["owner", "admin", "editor"].includes(role || "");
  const teamName = new Map((orgs || []).map((o) => [o.id, o.name]));
  const folderName = new Map(folders.folders.map((f: any) => [f.id, f.name]));
  const mine = (rows || []).filter((p) => edits(roles.get(p.id)));
  const thumbs = await thumbsFor(supabase, mine);
  const projects = mine.map((p) => ({
    id: p.id,
    name: p.name,
    teamId: p.org_id,
    team: teamName.get(p.org_id) || "",
    folder: (folderName.get(folders.folderOf[p.id]) as string) ?? null,
    updatedAt: p.updated_at,
    thumb: thumbs.get(p.id) ?? null,
  }));
  // Teams you can make a project in.
  const teams = (orgs || []).filter((o) => edits(memberships?.find((m) => m.org_id === o.id)?.role)).map((o) => ({ id: o.id, name: o.name }));

  return <ConnectForm origin={origin} extension={isExtension(origin)} projects={projects} teams={teams} initial={projects.some((p) => p.id === wanted) ? wanted : null} email={auth.user.email || ""} />;
}
