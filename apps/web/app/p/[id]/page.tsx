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
  const { data: project } = await supabase.from("projects").select("id, name").eq("id", id).maybeSingle();
  if (!project) notFound();
  const markup = await fs.readFile(path.join(process.cwd(), "generated/canvas-body.html"), "utf8");
  return (
    <>
      <link rel="stylesheet" href="/canvas.css" />
      <CanvasHost projectId={project.id} name={project.name} markup={markup} supabaseUrl={env.supabaseUrl} anonKey={env.supabaseAnonKey} />
    </>
  );
}
