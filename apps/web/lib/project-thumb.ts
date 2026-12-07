// A project's preview: its first page, as the canvas lays it out, scaled to fit.
// Used by the projects page and the Connect window the toolbar/extension opens.

export type Thumb = { w: number; h: number; items: { x: number; y: number; w: number; h: number; src: string | null }[] };

// How many snapshots a preview draws at most (each is a full picture).
const THUMB_MAX = 16;

export function thumbOf(projectId: string, state: any, snaps: any[]): Thumb | null {
  const pages = Object.values(state?.pages || {}).filter((p: any) => !p.deleted) as any[];
  if (!pages.length) return null;
  pages.sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0));
  const byId = new Map(snaps.map((s) => [s.id, s]));
  const placed = (Object.values(state?.placements || {}) as any[])
    .filter((p) => !p.deleted && p.pageId === pages[0].id && byId.has(p.id))
    .map((p) => {
      const s = byId.get(p.id);
      const m = s.meta || {};
      const w = m.viewport?.w || 1280;
      const h = m.pageHeight || m.docHeight || m.viewport?.h || 800;
      const src = s.picture_sha && m.preview?.v ? `/api/projects/${projectId}/pictures/${encodeURIComponent(s.id)}?v=${m.preview.v}` : null;
      return { x: p.x, y: p.y, w, h, src };
    })
    .sort((a, b) => a.y - b.y || a.x - b.x)
    .slice(0, THUMB_MAX);
  if (!placed.length) return null;
  const x0 = Math.min(...placed.map((p) => p.x));
  const y0 = Math.min(...placed.map((p) => p.y));
  const w = Math.max(...placed.map((p) => p.x + p.w)) - x0;
  const h = Math.max(...placed.map((p) => p.y + p.h)) - y0;
  return { w, h, items: placed.map((p) => ({ ...p, x: p.x - x0, y: p.y - y0 })) };
}

// Previews for these projects (each { id, state }), read as the signed-in user.
export async function thumbsFor(supabase: any, projects: { id: string; state: any }[]): Promise<Map<string, Thumb | null>> {
  const ids = projects.map((p) => p.id);
  const { data: snaps } = ids.length
    ? await supabase.from("snapshots").select("project_id, id, meta, picture_sha").in("project_id", ids).is("deleted_at", null)
    : { data: [] as any[] };
  const by = new Map<string, any[]>();
  for (const s of snaps || []) by.set(s.project_id, [...(by.get(s.project_id) || []), s]);
  return new Map(projects.map((p) => [p.id, thumbOf(p.id, p.state, by.get(p.id) || [])]));
}
