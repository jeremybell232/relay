import { NextResponse } from "next/server";
import { canEdit, caller, HttpError, projectRole, route } from "@/lib/access";
import { db } from "@/lib/db";
import { broadcast, snapshotMeta } from "@/lib/project";
import { attachPicture, pictureExists } from "@/lib/snapshots";

type Ctx = { params: Promise<{ id: string; sid: string }> };

async function editable(req: Request, params: Ctx["params"]) {
  const { id, sid } = await params;
  const { userId } = await caller(req);
  const { role, orgId } = await projectRole(id, userId);
  if (!canEdit(role)) throw new HttpError(403, "Only editors can change snapshots");
  return { id, sid, orgId };
}

// To the trash (restorable: undo).
export const DELETE = route(async (req: Request, { params }: Ctx) => {
  const { id, sid } = await editable(req, params);
  await db.q("update snapshots set deleted_at = now() where project_id = $1 and id = $2 and deleted_at is null", [id, sid]);
  await broadcast(id, "deleted", { id: sid });
  return NextResponse.json({ ok: true });
});

// Rename, and/or attach its picture once one's been taken (the relay CLI renders it
// after uploading the page, so the snapshot shows up without waiting for it).
export const PATCH = route(async (req: Request, { params }: Ctx) => {
  const { id, sid, orgId } = await editable(req, params);
  const body = await req.json();
  let row: any;
  if (body.label !== undefined)
    [row] = await db.q("update snapshots set label = $3 where project_id = $1 and id = $2 returning *", [id, sid, String(body.label ?? "").replace(/\s+/g, " ").trim().slice(0, 200)]);
  if (body.picture) {
    const { sha, w, h, r } = body.picture;
    if (!(await pictureExists(orgId, sha))) throw new HttpError(400, "The picture wasn't uploaded");
    const meta = await attachPicture(id, sid, sha, { w, h, r });
    if (!meta) throw new HttpError(404, "Not found");
    return NextResponse.json(meta);
  }
  if (!row) throw new HttpError(404, "Not found");
  const meta = snapshotMeta(row);
  await broadcast(id, "updated", meta);
  return NextResponse.json(meta);
});
