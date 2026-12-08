import { redirect } from "next/navigation";
import { supabaseForUser } from "@/lib/supabase/server";
import { cleanOrigin, isExtension } from "@relay/server/capture-tokens.js";
import { thumbsFor } from "@/lib/project-thumb";
import { db } from "@/lib/db";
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
  const { data: rows } = await supabase.from("projects").select("id, name, org_id, state").is("deleted_at", null).order("updated_at", { ascending: false });
  const roles = new Map<string, string>(
    (await db.q("select id, project_role_of(id, $2) as role from projects where id = any($1::uuid[])", [(rows || []).map((p) => p.id), auth.user.id])).map((r: any) => [r.id, r.role]),
  );
  const { data: orgs } = await supabase.from("orgs").select("id, name");
  const teamName = new Map((orgs || []).map((o) => [o.id, o.name]));
  const mine = (rows || []).filter((p) => ["owner", "admin", "editor"].includes(roles.get(p.id) || ""));
  const thumbs = await thumbsFor(supabase, mine);
  const projects = mine.map((p) => ({ id: p.id, name: p.name, team: teamName.get(p.org_id) || "", thumb: thumbs.get(p.id) ?? null }));

  return (
    <main className="shell" style={{ maxWidth: 440, padding: "32px 24px" }}>
      <h1>Connect relay</h1>
      {projects.length ? (
        <ConnectForm origin={origin} extension={isExtension(origin)} projects={projects} initial={projects.some((p) => p.id === wanted) ? wanted : null} />
      ) : (
        <div className="card">
          <p style={{ marginTop: 0 }}>You don't have a project you can add snapshots to yet.</p>
          <a href="/projects" target="_blank">Create one</a>, then click Connect in the toolbar again.
        </div>
      )}
      <p className="muted" style={{ marginTop: 16 }}>Signed in as {auth.user.email}</p>
    </main>
  );
}
