import { NextResponse } from "next/server";
import { readAccess, route } from "@/lib/access";
import { db } from "@/lib/db";

type Ctx = { params: Promise<{ id: string }> };

// The whole project state and where its op log is up to; a canvas loads this, then
// follows the project's live channel.
export const GET = route(async (req: Request, { params }: Ctx) => {
  const { id } = await params;
  const { role, userId } = await readAccess(req, id); // also for anyone, when the file's link is
  const [project] = await db.q("select name, state, seq from projects where id = $1", [id]);
  const [prefs] = userId ? await db.q("select active_page, cameras, theme from user_project_prefs where user_id = $1 and project_id = $2", [userId, id]) : [];
  return NextResponse.json({
    name: project.name,
    role,
    state: project.state,
    seq: Number(project.seq),
    prefs: { activePage: prefs?.active_page || null, cameras: prefs?.cameras || {}, theme: prefs?.theme || null },
  });
});
