import { NextResponse } from "next/server";
import { canEdit, caller, HttpError, projectRole, route } from "@/lib/access";
import { db } from "@/lib/db";
import { broadcast } from "@/lib/project";
import { insertSnapshot, verifyHtml } from "@/lib/snapshots";
import { queuePicture } from "@/lib/pictures";
import { applyBatch } from "@relay/server/cloud-project.js";
import { keyBetween, newOpId } from "@relay/core";

type Ctx = { params: Promise<{ id: string }> };

// Moves a local project in (`relay upload`): its snapshots (files already uploaded
// through prepare) and its pages, placements and annotations, added after anything
// already there. Ids are kept, so running it again doesn't duplicate anything.
export const POST = route(async (req: Request, { params }: Ctx) => {
  const { id } = await params;
  const { userId } = await caller(req);
  const { role, orgId } = await projectRole(id, userId);
  if (!canEdit(role)) throw new HttpError(403, "Only editors can import");
  const { state, snapshots = [] } = await req.json();
  if (!state || typeof state !== "object" || state.version !== 3) throw new HttpError(400, "Expected a version 3 state");
  if (!Array.isArray(snapshots) || snapshots.length > 2000) throw new HttpError(400, "Up to 2000 snapshots at a time");

  const added = [];
  for (const s of snapshots) {
    await verifyHtml(orgId, s.html_sha);
    added.push(await insertSnapshot(id, userId, s));
    if (!s.picture_sha) await queuePicture(id, added.at(-1).id, { delaySeconds: 0 });
  }
  const imported = added.length;

  const [project] = await db.q("select state from projects where id = $1", [id]);
  const current = project.state;
  const clientId = `import-${userId.slice(0, 8)}`;
  const ops: any[] = [];
  const create = (entity: string, eid: string, fields: object) => ops.push({ opId: newOpId(clientId), clientId, kind: "create", entity, id: eid, fields });
  // Pages go after the project's own, in their order.
  let last = Object.values(current.pages || {}).filter((p: any) => !p.deleted).map((p: any) => p.sortKey).sort().at(-1) || null;
  const pages = Object.values(state.pages || {}).filter((p: any) => !p.deleted).sort((a: any, b: any) => (a.sortKey < b.sortKey ? -1 : 1)) as any[];
  for (const p of pages) {
    if (current.pages?.[p.id]) continue;
    last = keyBetween(last, null);
    create("pages", p.id, { name: p.name, sortKey: last });
  }
  for (const entity of ["placements", "annotations"]) {
    for (const e of Object.values(state[entity] || {}) as any[]) {
      if (e.deleted || current[entity]?.[e.id]) continue;
      const { id: eid, deleted, ...fields } = e;
      create(entity, eid, fields);
    }
  }
  if (state.project?.theme && !current.project?.theme) ops.push({ opId: newOpId(clientId), clientId, kind: "patch", entity: "project", id: "project", fields: { theme: state.project.theme } });

  const result = await applyBatch(db, { projectId: id, userId, clientId, role, ops });
  for (const meta of added) await broadcast(id, "restored", meta); // open canvases pick them up
  if (result.accepted.length) await broadcast(id, "ops", { entries: result.accepted });
  return NextResponse.json({ snapshots: imported, ops: result.accepted.length, rejected: result.rejected });
});
