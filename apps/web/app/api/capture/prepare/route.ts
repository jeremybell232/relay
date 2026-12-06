import { NextResponse } from "next/server";
import { prepareUploads } from "@/lib/snapshots";
import { captureCaller, captureRoute, preflight } from "@/lib/capture";

// Step one of a snap from a website: where to upload the page (a signed URL), unless
// the team already has it.
export const POST = captureRoute(async (req: Request) => {
  const { orgId } = await captureCaller(req);
  const { html_sha } = await req.json().catch(() => ({}));
  return NextResponse.json({ uploads: await prepareUploads(orgId, { html_sha }) });
});

export const OPTIONS = preflight;
