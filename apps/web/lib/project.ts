import { supabaseAdmin } from "@/lib/supabase/server";
import { db } from "@/lib/db";

// Tells everyone with the project open. Members listen on the private channel
// "project:<id>" (row-level security on realtime.messages checks membership).
export async function broadcast(projectId: string, event: string, payload: unknown) {
  const channel = supabaseAdmin().channel(`project:${projectId}`, { config: { private: true } });
  const res = await channel.httpSend(event, payload).catch((e) => ({ success: false, error: String(e) }));
  supabaseAdmin().removeChannel(channel);
  if (!res.success) console.warn(`[relay] broadcast ${event} failed`, res);
}

// A snapshot record as the canvas expects it (the same shape the local server serves).
export function snapshotMeta(row: any) {
  return {
    ...(row.meta || {}),
    id: row.id,
    label: row.label || "",
    ...(row.page_hint ? { page: row.page_hint } : {}),
    ...(row.picture_sha ? { preview: { ...(row.meta?.preview || {}), v: row.picture_sha.slice(0, 12) } } : {}),
    createdAt: row.meta?.createdAt || row.created_at,
  };
}

export async function listSnapshots(projectId: string) {
  const rows = await db.q("select * from snapshots where project_id = $1 and deleted_at is null order by created_at", [projectId]);
  return rows.map(snapshotMeta);
}

export const objectPath = (orgId: string, sha: string, ext: "html" | "webp") => `${orgId}/${sha}.${ext}`;
