import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { captureCaller, captureRoute, preflight } from "@/lib/capture";
import { revokeCaptureToken } from "@relay/server/capture-tokens.js";
import { pagesInOrder } from "@relay/core";

// The toolbar's connection: which project it snaps into, and that project's pages.
export const GET = captureRoute(async (req: Request) => {
  const { projectId } = await captureCaller(req);
  const [p] = await db.q("select name, state from projects where id = $1", [projectId]);
  return NextResponse.json({
    project: { id: projectId, name: p.name },
    pages: pagesInOrder(p.state).map((pg: any) => ({ id: pg.id, name: pg.name })),
  });
});

// Disconnect: this token stops working.
export const DELETE = captureRoute(async (req: Request) => {
  const auth = req.headers.get("authorization") || "";
  await revokeCaptureToken(db.q, auth.slice(7).trim());
  return new NextResponse(null, { status: 204 });
});

export const OPTIONS = preflight;
