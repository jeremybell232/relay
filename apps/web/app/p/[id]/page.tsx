import fs from "node:fs/promises";
import path from "node:path";
import { notFound, redirect } from "next/navigation";
import { supabaseForUser } from "@/lib/supabase/server";
import { env } from "@/lib/env";
import { CanvasHost } from "./canvas-host";

export const metadata = { title: "relay" };

// A project's canvas: the same canvas the local relay serves, with a store that talks
// to this project in the cloud.
export default async function ProjectCanvas({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await supabaseForUser();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect(`/login?next=/p/${id}`);
  // Row-level security: not found unless you're on the project's team.
  const { data: project } = await supabase.from("projects").select("id, name, theme:state->project->>theme").eq("id", id).maybeSingle();
  if (!project) notFound();
  const markup = await fs.readFile(path.join(process.cwd(), "generated/canvas-body.html"), "utf8");
  return (
    <>
      <link rel="stylesheet" href="/canvas.css" />
      {/* The project's theme before anything is drawn (canvas.js loads later): no flash of
          the other one. Unset: what this browser last showed, else the system's. */}
      <script dangerouslySetInnerHTML={{ __html: themeScript(project.theme === "dark" || project.theme === "light" ? project.theme : null) }} />
      <CanvasHost projectId={project.id} name={project.name} markup={markup} supabaseUrl={env.supabaseUrl} anonKey={env.supabaseAnonKey} />
    </>
  );
}

const themeScript = (theme: string | null) => `try {
  var t = ${JSON.stringify(theme)} || localStorage.getItem("relay:theme:" + location.host + location.pathname);
  document.documentElement.dataset.theme = t === "dark" || t === "light" ? t : matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
} catch (e) {}`;
