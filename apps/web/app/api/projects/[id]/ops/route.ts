import { NextResponse, after } from "next/server";
import { HttpError, readAccess, route } from "@/lib/access";
import { db } from "@/lib/db";
import { broadcast } from "@/lib/project";
import { applyBatch, opsSince } from "@relay/server/cloud-project.js";
import { notifyComments } from "@relay/server/notifications.js";
import { emailNewComments } from "@/lib/comment-emails";

type Ctx = { params: Promise<{ id: string }> };

// Ops after ?since=, for catching up. 410: the log doesn't go back that far; reload.
export const GET = route(async (req: Request, { params }: Ctx) => {
  const { id } = await params;
  await readAccess(req, id);
  const since = Number(new URL(req.url).searchParams.get("since") || 0);
  const entries = await opsSince(db, id, since);
  return entries ? NextResponse.json({ entries }) : NextResponse.json({ error: "Reload the state" }, { status: 410 });
});

// A batch of ops from a canvas: applied in order, then sent to everyone with the project open.
export const POST = route(async (req: Request, { params }: Ctx) => {
  const { id } = await params;
  // Through the file's link, signed in: you can view, and comment (annotations only).
  const { role, userId } = await readAccess(req, id);
  if (!userId) throw new HttpError(401, "Sign in to comment");
  const { clientId, ops } = await req.json();
  if (!Array.isArray(ops) || ops.length > 500) return NextResponse.json({ error: "Expected up to 500 ops" }, { status: 400 });
  const result = await applyBatch(db, { projectId: id, userId, clientId, role, ops });
  if (result.accepted.length) await broadcast(id, "ops", { entries: result.accepted });
  // New comments, replies and resolved threads: tell the people in the conversation (the
  // bell on the projects page, and by email), after responding.
  if (result.accepted.some((e: any) => e.op.entity === "comments" || e.resolved)) {
    const origin = new URL(req.url).origin;
    after(() => notifyComments(db, { projectId: id, entries: result.accepted }).catch((e) => console.error("notifications failed", e)));
    after(() => emailNewComments(id, result.accepted, origin).catch((e) => console.error("comment emails failed", e)));
  }
  return NextResponse.json(result, { status: result.rejected.length && !result.accepted.length ? 400 : 200 });
});
