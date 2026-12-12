import { NextResponse } from "next/server";
import { HttpError, readAccess, route } from "@/lib/access";
import { db } from "@/lib/db";
import { markRead, readsOf } from "@relay/server/comment-reads.js";

type Ctx = { params: Promise<{ id: string }> };

// Which comments you've read in this file (yours alone, on every device).
export const GET = route(async (req: Request, { params }: Ctx) => {
  const { id } = await params;
  const { userId } = await readAccess(req, id);
  if (!userId) throw new HttpError(401, "Sign in first");
  return NextResponse.json(await readsOf(db, { projectId: id, userId }));
});

// { threads: { [thread id]: when its newest comment you've seen was written, or "" for unread } }
export const PUT = route(async (req: Request, { params }: Ctx) => {
  const { id } = await params;
  const { userId } = await readAccess(req, id);
  if (!userId) throw new HttpError(401, "Sign in first");
  const { threads } = await req.json();
  await markRead(db, { projectId: id, userId, threads });
  return NextResponse.json({ ok: true });
});
