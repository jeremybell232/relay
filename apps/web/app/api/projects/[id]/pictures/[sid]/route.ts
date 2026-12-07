import { caller, projectRole, route } from "@/lib/access";
import { db } from "@/lib/db";
import { readPicture } from "@/lib/snapshots";

type Ctx = { params: Promise<{ id: string; sid: string }> };

// A snapshot's picture. Served as the image itself, not a redirect to a short-lived
// storage link: the canvas asks for `?v=<the picture's hash>`, so the same address is
// always the same picture and the browser can keep it, and a card scrolled back into
// view (or shown again when zooming out) draws at once instead of white for a second.
export const GET = route(async (req: Request, { params }: Ctx) => {
  const { id, sid } = await params;
  const { userId } = await caller(req);
  const { orgId } = await projectRole(id, userId);
  const [row] = await db.q("select picture_sha from snapshots where project_id = $1 and id = $2", [id, sid]);
  if (!row?.picture_sha) return new Response("Not found", { status: 404 });
  const v = new URL(req.url).searchParams.get("v");
  const exact = !!v && row.picture_sha.startsWith(v);
  return new Response(new Uint8Array(await readPicture(orgId, row.picture_sha)), {
    headers: {
      "content-type": "image/webp",
      // Private: the picture is the team's. Kept for good when it's addressed by its hash.
      "cache-control": exact ? "private, max-age=31536000, immutable" : "private, no-cache",
    },
  });
});
