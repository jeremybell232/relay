import { NextResponse } from "next/server";
import { caller, projectRole, route } from "@/lib/access";
import { db } from "@/lib/db";
import { broadcast } from "@/lib/project";
import { applyBatch, opsSince } from "@relay/server/cloud-project.js";

type Ctx = { params: Promise<{ id: string }> };

// Ops after ?since=, for catching up. 410: the log doesn't go back that far; reload.
export const GET = route(async (req: Request, { params }: Ctx) => {
  const { id } = await params;
  const { userId } = await caller(req);
  await projectRole(id, userId);
  const since = Number(new URL(req.url).searchParams.get("since") || 0);
  const entries = await opsSince(db, id, since);
  return entries ? NextResponse.json({ entries }) : NextResponse.json({ error: "Reload the state" }, { status: 410 });
});

// A batch of ops from a canvas: applied in order, then sent to everyone with the project open.
export const POST = route(async (req: Request, { params }: Ctx) => {
  const { id } = await params;
  const { userId } = await caller(req);
  const { role } = await projectRole(id, userId);
  const { clientId, ops } = await req.json();
  if (!Array.isArray(ops) || ops.length > 500) return NextResponse.json({ error: "Expected up to 500 ops" }, { status: 400 });
  const result = await applyBatch(db, { projectId: id, userId, clientId, role, ops });
  if (result.accepted.length) await broadcast(id, "ops", { entries: result.accepted });
  return NextResponse.json(result, { status: result.rejected.length && !result.accepted.length ? 400 : 200 });
});
