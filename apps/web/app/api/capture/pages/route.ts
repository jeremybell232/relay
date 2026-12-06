import { NextResponse } from "next/server";
import { randomBytes } from "node:crypto";
import { db } from "@/lib/db";
import { HttpError } from "@/lib/access";
import { broadcast } from "@/lib/project";
import { captureCaller, captureRoute, preflight } from "@/lib/capture";
import { applyBatch } from "@relay/server/cloud-project.js";
import { keyBetween, newOpId, pagesInOrder } from "@relay/core";

// "Add page" in the toolbar's page picker.
export const POST = captureRoute(async (req: Request) => {
  const { userId, projectId } = await captureCaller(req);
  const { name } = await req.json().catch(() => ({}));
  const title = String(name || "").replace(/\s+/g, " ").trim().slice(0, 80);
  if (!title) throw new HttpError(400, "Name the page");
  const [p] = await db.q("select state from projects where id = $1", [projectId]);
  const pages = pagesInOrder(p.state);
  const id = `p${randomBytes(5).toString("hex")}`;
  const clientId = `capture-${randomBytes(4).toString("hex")}`;
  const op = { opId: newOpId(clientId), clientId, kind: "create", entity: "pages", id, fields: { name: title, sortKey: keyBetween(pages.at(-1)?.sortKey ?? null, null) } };
  const result = await applyBatch(db, { projectId, userId, clientId, role: "editor", ops: [op] });
  if (!result.accepted.length) throw new HttpError(400, "Couldn't add the page");
  await broadcast(projectId, "ops", { entries: result.accepted });
  return NextResponse.json({ id, name: title }, { status: 201 });
});

export const OPTIONS = preflight;
