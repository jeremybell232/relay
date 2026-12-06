import { NextResponse } from "next/server";
import { canEdit, caller, HttpError, projectRole, route } from "@/lib/access";
import { db } from "@/lib/db";
import { broadcast, snapshotMeta } from "@/lib/project";

type Ctx = { params: Promise<{ id: string; sid: string }> };

async function editable(req: Request, params: Ctx["params"]) {
  const { id, sid } = await params;
  const { userId } = await caller(req);
  const { role } = await projectRole(id, userId);
  if (!canEdit(role)) throw new HttpError(403, "Only editors can change snapshots");
  return { id, sid };
}

// To the trash (restorable: undo).
export const DELETE = route(async (req: Request, { params }: Ctx) => {
  const { id, sid } = await editable(req, params);
  await db.q("update snapshots set deleted_at = now() where project_id = $1 and id = $2 and deleted_at is null", [id, sid]);
  await broadcast(id, "deleted", { id: sid });
  return NextResponse.json({ ok: true });
});

// Rename.
export const PATCH = route(async (req: Request, { params }: Ctx) => {
  const { id, sid } = await editable(req, params);
  const { label } = await req.json();
  const [row] = await db.q("update snapshots set label = $3 where project_id = $1 and id = $2 returning *", [id, sid, String(label ?? "").replace(/\s+/g, " ").trim().slice(0, 200)]);
  if (!row) throw new HttpError(404, "Not found");
  const meta = snapshotMeta(row);
  await broadcast(id, "updated", meta);
  return NextResponse.json(meta);
});
