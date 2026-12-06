import { NextResponse } from "next/server";
import { canEdit, caller, HttpError, projectRole, route } from "@/lib/access";
import { prepareUploads } from "@/lib/snapshots";

type Ctx = { params: Promise<{ id: string }> };

// Step one of adding a snapshot: which files to upload, and where (signed URLs).
export const POST = route(async (req: Request, { params }: Ctx) => {
  const { id } = await params;
  const { userId } = await caller(req);
  const { role, orgId } = await projectRole(id, userId);
  if (!canEdit(role)) throw new HttpError(403, "Only editors can add snapshots");
  const { html_sha, picture_sha } = await req.json();
  return NextResponse.json({ uploads: await prepareUploads(orgId, { html_sha, picture_sha }) });
});
