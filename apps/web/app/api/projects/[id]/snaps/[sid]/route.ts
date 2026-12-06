import { caller, projectRole, route } from "@/lib/access";
import { db } from "@/lib/db";
import { readHtml } from "@/lib/snapshots";

type Ctx = { params: Promise<{ id: string; sid: string }> };

// A snapshot's frozen page, from this site's own origin (the canvas reads inside its
// frames to pin annotations to elements). Nothing in it can run: no scripts, no plugins.
export const GET = route(async (req: Request, { params }: Ctx) => {
  const { id, sid } = await params;
  const { userId } = await caller(req);
  const { orgId } = await projectRole(id, userId);
  const [row] = await db.q("select html_sha from snapshots where project_id = $1 and id = $2", [id, sid]);
  if (!row) return new Response("Not found", { status: 404 });
  const html = await readHtml(orgId, row.html_sha);
  return new Response(new Uint8Array(html), {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": "sandbox allow-same-origin; script-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, max-age=31536000, immutable",
    },
  });
});
