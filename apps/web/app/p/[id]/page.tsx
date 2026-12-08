import fs from "node:fs/promises";
import path from "node:path";
import { notFound, redirect } from "next/navigation";
import { supabaseForUser } from "@/lib/supabase/server";
import { env } from "@/lib/env";
import { db } from "@/lib/db";
import { CanvasHost } from "./canvas-host";

export const metadata = { title: "relay" };

// A project's canvas: the same canvas the local relay serves, with a store that talks
// to this project in the cloud.
export default async function ProjectCanvas({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await supabaseForUser();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect(`/login?next=/p/${id}`);
  // Row-level security: not found unless you're on the project's team or it's shared with you.
  const { data: project } = await supabase.from("projects").select("id, name").eq("id", id).is("deleted_at", null).maybeSingle();
  if (!project) notFound();
  const [{ role }] = await db.q("select project_role_of($1, $2) as role", [id, auth.user.id]);
  // Your theme on this canvas (row-level security: only your own prefs).
  const { data: prefs } = await supabase.from("user_project_prefs").select("theme").eq("project_id", id).eq("user_id", auth.user.id).maybeSingle();
  const markup = await fs.readFile(path.join(process.cwd(), "generated/canvas-body.html"), "utf8");
  return (
    <>
      <link rel="stylesheet" href="/canvas.css" />
      {/* Your theme before anything is drawn (canvas.js loads later): no flash of the other
          one. Not picked on this canvas: your last one in this browser, else the system's. */}
      <script dangerouslySetInnerHTML={{ __html: themeScript(prefs?.theme === "dark" || prefs?.theme === "light" ? prefs.theme : null) }} />
      <CanvasHost projectId={project.id} name={project.name} markup={markup} supabaseUrl={env.supabaseUrl} anonKey={env.supabaseAnonKey} readOnly={role === "commenter"} />
    </>
  );
}

const themeScript = (theme: string | null) => `try {
  var t = ${JSON.stringify(theme)} || localStorage.getItem("relay:theme");
  document.documentElement.dataset.theme = t === "dark" || t === "light" ? t : matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
} catch (e) {}`;
