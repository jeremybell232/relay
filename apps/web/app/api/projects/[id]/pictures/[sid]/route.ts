import { caller, projectRole, route } from "@/lib/access";
import { db } from "@/lib/db";
import { pictureUrl } from "@/lib/snapshots";

type Ctx = { params: Promise<{ id: string; sid: string }> };

// A snapshot's picture: a short-lived link to the private file.
export const GET = route(async (req: Request, { params }: Ctx) => {
  const { id, sid } = await params;
  const { userId } = await caller(req);
  const { orgId } = await projectRole(id, userId);
  const [row] = await db.q("select picture_sha from snapshots where project_id = $1 and id = $2", [id, sid]);
  if (!row?.picture_sha) return new Response("Not found", { status: 404 });
  return Response.redirect(await pictureUrl(orgId, row.picture_sha), 302);
});
