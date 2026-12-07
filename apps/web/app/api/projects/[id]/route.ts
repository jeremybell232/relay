import { NextResponse } from "next/server";
import { caller, route } from "@/lib/access";
import { db } from "@/lib/db";
import { renameProject } from "@relay/server/project-files.js";

type Ctx = { params: Promise<{ id: string }> };

// Renames the project (from its canvas: click the name in the panel header).
export const PATCH = route(async (req: Request, { params }: Ctx) => {
  const { id } = await params;
  const { userId } = await caller(req);
  const { name } = await req.json().catch(() => ({}));
  const clean = await db.tx((q) => renameProject(q, { projectId: id, userId, name }));
  return NextResponse.json({ name: clean });
});
