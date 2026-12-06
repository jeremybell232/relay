import { NextResponse } from "next/server";
import { canEdit, caller, HttpError, projectRole, route } from "@/lib/access";
import { renderPicture } from "@/lib/pictures";

type Ctx = { params: Promise<{ id: string; sid: string }> };
export const maxDuration = 120;

// Take a snapshot's picture now, in the cloud: for snapshots from before cloud pictures,
// or whose queued picture failed. ?force=1 retakes one it already has.
export const POST = route(async (req: Request, { params }: Ctx) => {
  const { id, sid } = await params;
  const { userId } = await caller(req);
  const { role } = await projectRole(id, userId);
  if (!canEdit(role)) throw new HttpError(403, "Only editors can take pictures");
  const force = new URL(req.url).searchParams.get("force") === "1";
  return NextResponse.json({ result: await renderPicture(id, sid, { force }) });
});
