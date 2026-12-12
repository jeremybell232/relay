import fs from "node:fs/promises";
import path from "node:path";
import { notFound, redirect } from "next/navigation";
import { after } from "next/server";
import { supabaseForUser } from "@/lib/supabase/server";
import { env } from "@/lib/env";
import { db } from "@/lib/db";
import { otherAccounts } from "@/lib/accounts";
import { hasAsked } from "@relay/server/access-requests.js";
import { hideProject } from "@relay/server/folders.js";
import { invitesFor, noteInFile } from "@relay/server/sharing.js";
import { CanvasHost } from "./canvas-host";
import { NoAccess } from "./no-access";

export const metadata = { title: "relay", robots: { index: false, follow: false } };

// A project's canvas: the same canvas the local relay serves, with a store that talks
// to this project in the cloud. Also for anyone with its link, when the link is for
// anyone: view only when signed out, and comments when signed in.
export default async function ProjectCanvas({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ share?: string }> }) {
  const { id } = await params;
  const toShare = (await searchParams).share !== undefined; // from the email about someone asking for access
  const supabase = await supabaseForUser();
  const { data: auth } = await supabase.auth.getUser();
  const user = auth.user;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const [project] = await db.q(
    "select id, name, org_id, link_access, project_role_of(id, $2::uuid) as role from projects where id = $1 and deleted_at is null",
    [id, user?.id ?? null],
  );
  if (!project?.role && project?.link_access !== "view") {
    if (!user) redirect(`/login?next=${encodeURIComponent(`/p/${id}${toShare ? "?share" : ""}`)}`);
    // Not there looks the same as no access: this says nothing about the file, unless
    // you've been invited to it.
    const [invites, others, asked] = await Promise.all([
      project ? invitesFor(db.q, user.email) : [],
      otherAccounts(user.id),
      hasAsked(db.q, { projectId: id, userId: user.id }).catch(() => false),
    ]);
    const inv = invites.find((i: any) => i.project_id === id) || invites.find((i: any) => !i.project_id && i.org_id === project?.org_id);
    return (
      <NoAccess
        projectId={id}
        email={user.email || ""}
        asked={asked}
        invite={inv ? { id: inv.id, by: inv.invited_by || "Someone", what: inv.project_id ? `“${inv.file}”` : `the ${inv.team} team` } : null}
        others={others.map((a) => ({ id: a.id, email: a.email }))}
      />
    );
  }
  const role = project.role as string | null;
  // Removed from your projects page, but here you are again: it goes back there.
  // And having opened it, you're in its Share dialog.
  if (user && role)
    after(() => Promise.allSettled([hideProject(db.q, { projectId: id, userId: user.id, on: false }), noteInFile(db.q, { projectId: id, userIds: [user.id] })]));
  const access = role === "owner" || role === "admin" || role === "editor" ? "edit" : role ? "comment" : user ? "link-comment" : "link-view";
  // Your theme on this canvas (row-level security: only your own prefs).
  const { data: prefs } = user
    ? await supabase.from("user_project_prefs").select("theme").eq("project_id", id).eq("user_id", user.id).maybeSingle()
    : { data: null };
  const markup = await fs.readFile(path.join(process.cwd(), "generated/canvas-body.html"), "utf8");
  return (
    <>
      <link rel="stylesheet" href="/canvas.css" />
      {/* Your theme before anything is drawn (canvas.js loads later): no flash of the other
          one. Not picked on this canvas: your last one in this browser, else the system's. */}
      <script dangerouslySetInnerHTML={{ __html: themeScript(prefs?.theme === "dark" || prefs?.theme === "light" ? prefs.theme : null) }} />
      <CanvasHost projectId={project.id} name={project.name} markup={markup} supabaseUrl={env.supabaseUrl} anonKey={env.supabaseAnonKey} access={access} toShare={toShare} />
    </>
  );
}

const themeScript = (theme: string | null) => `try {
  var t = ${JSON.stringify(theme)} || localStorage.getItem("relay:theme");
  document.documentElement.dataset.theme = t === "dark" || t === "light" ? t : matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
} catch (e) {}`;
