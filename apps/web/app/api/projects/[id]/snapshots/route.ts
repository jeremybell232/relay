import { NextResponse } from "next/server";
import { canEdit, caller, HttpError, projectRole, route } from "@/lib/access";
import { broadcast, listSnapshots } from "@/lib/project";
import { insertSnapshot, verifyHtml } from "@/lib/snapshots";
import { queuePicture } from "@/lib/pictures";

type Ctx = { params: Promise<{ id: string }> };

export const GET = route(async (req: Request, { params }: Ctx) => {
  const { id } = await params;
  const { userId } = await caller(req);
  await projectRole(id, userId);
  return NextResponse.json(await listSnapshots(id));
});

// A new snapshot, after its files are uploaded (see prepare): it appears on every open canvas.
export const POST = route(async (req: Request, { params }: Ctx) => {
  const { id } = await params;
  const { userId } = await caller(req);
  const { role, orgId } = await projectRole(id, userId);
  if (!canEdit(role)) throw new HttpError(403, "Only editors can add snapshots");
  const body = await req.json();
  await verifyHtml(orgId, body.html_sha);
  const meta = await insertSnapshot(id, userId, body);
  await broadcast(id, "snapshot", meta);
  if (!body.picture_sha) await queuePicture(id, meta.id);
  return NextResponse.json(meta, { status: 201 });
});
