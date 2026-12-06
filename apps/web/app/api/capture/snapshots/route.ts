import { NextResponse } from "next/server";
import { broadcast } from "@/lib/project";
import { insertSnapshot, verifyHtml } from "@/lib/snapshots";
import { queuePicture } from "@/lib/pictures";
import { HttpError } from "@/lib/access";
import { captureCaller, captureRoute, preflight } from "@/lib/capture";
import { isExtension } from "@relay/server/capture-tokens.js";

// Step two: the uploaded page becomes a snapshot on everyone's canvas. Its picture is
// taken in the cloud a few seconds later.
export const POST = captureRoute(async (req: Request) => {
  const { userId, projectId, orgId, origin } = await captureCaller(req);
  const body = await req.json().catch(() => ({}));
  // Snaps come from the site the connection was made for (the extension snaps any
  // site, and local files).
  let from = "";
  let scheme = "";
  try {
    const u = new URL(body.meta?.url);
    from = u.origin;
    scheme = u.protocol;
  } catch {}
  if (isExtension(origin) ? !/^(https?|file):$/.test(scheme) : from !== origin) throw new HttpError(400, "That page isn't on the connected website");
  await verifyHtml(orgId, body.html_sha);
  const meta = await insertSnapshot(projectId, userId, { meta: body.meta, label: body.label, html_sha: body.html_sha, page: body.page });
  await broadcast(projectId, "snapshot", meta);
  await queuePicture(projectId, meta.id);
  return NextResponse.json(meta, { status: 201 });
});

export const OPTIONS = preflight;
