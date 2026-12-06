import { NextResponse } from "next/server";
import { canEdit, caller, HttpError, projectRole, route } from "@/lib/access";
import { db } from "@/lib/db";
import { broadcast, snapshotMeta } from "@/lib/project";

type Ctx = { params: Promise<{ id: string; sid: string }> };

export const POST = route(async (req: Request, { params }: Ctx) => {
  const { id, sid } = await params;
  const { userId } = await caller(req);
  const { role } = await projectRole(id, userId);
  if (!canEdit(role)) throw new HttpError(403, "Only editors can change snapshots");
  const [row] = await db.q("update snapshots set deleted_at = null where project_id = $1 and id = $2 returning *", [id, sid]);
  if (!row) throw new HttpError(404, "Not in the trash any more");
  const meta = snapshotMeta(row);
  await broadcast(id, "restored", meta);
  return NextResponse.json(meta);
});
