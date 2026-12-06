import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { supabaseForUser } from "@/lib/supabase/server";
import { createProject, createTeam, signOut } from "./actions";

const when = (iso: string) => new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));

export default async function Projects() {
  const supabase = await supabaseForUser();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login?next=/projects");
  // Row-level security: only teams you're in, and their projects.
  const { data: orgs } = await supabase.from("orgs").select("id, name, memberships!inner(role)").eq("memberships.user_id", auth.user.id).order("created_at");
  const { data: projects } = await supabase.from("projects").select("id, name, org_id, updated_at").order("updated_at", { ascending: false });
  const h = await headers();
  const here = `${h.get("x-forwarded-proto") || "https"}://${h.get("host")}`;

  return (
    <main className="shell">
      <div className="row spread">
        <h1>Projects</h1>
        <form action={signOut} className="row">
          <span className="muted">{auth.user.email}</span>
          <button className="secondary">Sign out</button>
        </form>
      </div>

      {!orgs?.length && (
        <div className="card">
          <p style={{ marginTop: 0 }}>Start by creating a team. You can invite people to it later.</p>
          <form action={createTeam} className="row">
            <input name="name" placeholder="Team name" required style={{ flex: 1 }} aria-label="Team name" />
            <button>Create team</button>
          </form>
        </div>
      )}

      {orgs?.map((org: any) => {
        const role = org.memberships[0]?.role;
        const mine = (projects || []).filter((p) => p.org_id === org.id);
        return (
          <section key={org.id}>
            <h2>
              {org.name} · {role}
            </h2>
            <div className="list">
              {mine.map((p) => (
                <a key={p.id} href={`/p/${p.id}`} className="card project">
                  <div className="name">{p.name}</div>
                  <div className="when">Edited {when(p.updated_at)}</div>
                </a>
              ))}
              {role !== "commenter" && (
                <form action={createProject} className="card row">
                  <input type="hidden" name="org" value={org.id} />
                  <input name="name" placeholder="New project" required style={{ flex: 1, minWidth: 0 }} aria-label="Project name" />
                  <button>Create</button>
                </form>
              )}
            </div>
          </section>
        );
      })}

      {!!orgs?.length && (
        <section>
          <h2>Snap from your website</h2>
          <div className="card">
            <p style={{ marginTop: 0 }}>
              Add the relay toolbar to a site you're building. The first snap asks which project its snapshots go to.
            </p>
            <pre className="snippet">{`<script src="${here}/relay.js" defer></script>`}</pre>
            <p className="muted" style={{ marginBottom: 0 }}>
              Working locally with the relay CLI? Use <code>/relay</code> instead: it snaps into the folder's linked project.
            </p>
          </div>
        </section>
      )}

      {!!orgs?.length && (
        <details style={{ marginTop: 32 }}>
          <summary className="muted">Create another team</summary>
          <form action={createTeam} className="row" style={{ marginTop: 12 }}>
            <input name="name" placeholder="Team name" required aria-label="Team name" />
            <button className="secondary">Create team</button>
          </form>
        </details>
      )}
    </main>
  );
}
