import { NextResponse } from "next/server";
import { caller, projectRole, route } from "@/lib/access";
import { db } from "@/lib/db";

type Ctx = { params: Promise<{ id: string }> };

// Your current page and your camera on each page (yours alone, not shared).
export const PUT = route(async (req: Request, { params }: Ctx) => {
  const { id } = await params;
  const { userId } = await caller(req);
  await projectRole(id, userId);
  const { activePage, cameras } = await req.json();
  const clean: Record<string, { x: number; y: number; z: number }> = {};
  for (const [page, c] of Object.entries(cameras || {}) as [string, any][])
    if (/^[\w-]{1,64}$/.test(page) && [c?.x, c?.y, c?.z].every((n) => typeof n === "number" && isFinite(n))) clean[page] = { x: c.x, y: c.y, z: c.z };
  await db.q(
    `insert into user_project_prefs (user_id, project_id, active_page, cameras) values ($1, $2, $3, $4::text::jsonb)
     on conflict (user_id, project_id) do update set active_page = coalesce($3, user_project_prefs.active_page),
       cameras = user_project_prefs.cameras || $4::text::jsonb, updated_at = now()`,
    [userId, id, typeof activePage === "string" ? activePage.slice(0, 64) : null, JSON.stringify(clean)],
  );
  return NextResponse.json({ ok: true });
});
