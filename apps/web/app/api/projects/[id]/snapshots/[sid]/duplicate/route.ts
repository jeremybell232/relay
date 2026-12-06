import { NextResponse } from "next/server";
import { canEdit, caller, HttpError, projectRole, route } from "@/lib/access";
import { db } from "@/lib/db";
import { broadcast, snapshotMeta } from "@/lib/project";
import { newSnapshotId } from "@/lib/snapshots";

type Ctx = { params: Promise<{ id: string; sid: string }> };

// A copy under a new id (copy/paste, ⌘D). Same files, so nothing is uploaded again.
export const POST = route(async (req: Request, { params }: Ctx) => {
  const { id, sid } = await params;
  const { userId } = await caller(req);
  const { role } = await projectRole(id, userId);
  if (!canEdit(role)) throw new HttpError(403, "Only editors can change snapshots");
  const [row] = await db.q(
    `insert into snapshots (project_id, id, label, meta, html_sha, picture_sha, created_by)
     select project_id, $3, label, meta, html_sha, picture_sha, $4 from snapshots where project_id = $1 and id = $2
     returning *`,
    [id, sid, newSnapshotId(), userId],
  );
  if (!row) throw new HttpError(404, "Not found");
  const meta = snapshotMeta(row);
  await broadcast(id, "restored", meta);
  return NextResponse.json(meta, { status: 201 });
});
