// A project's preview: the frames at the top of its first page that has any, side by side
// and cropped to what was on screen, so they can be recognised at card size.
// Used by the projects page and the Connect window the toolbar/extension opens.

export type Thumb = { w: number; h: number; items: { x: number; y: number; w: number; h: number; src: string | null }[] };

// Frames are added while the preview stays no wider than this for its height: one desktop
// page, or a few phones.
const MAX_RATIO = 2.4;
const MAX_FRAMES = 4;

export function thumbOf(projectId: string, state: any, snaps: any[]): Thumb | null {
  const pages = (Object.values(state?.pages || {}) as any[]).filter((p) => !p.deleted);
  pages.sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0));
  const byId = new Map(snaps.map((s) => [s.id, s]));
  const placements = (Object.values(state?.placements || {}) as any[]).filter((p) => !p.deleted && byId.has(p.id));
  const page = pages.find((pg) => placements.some((p) => p.pageId === pg.id));
  if (!page) return null;

  const frames = placements
    .filter((p) => p.pageId === page.id)
    .map((p) => {
      const s = byId.get(p.id);
      const m = s.meta || {};
      const w = m.viewport?.w || 1280;
      const full = m.pageHeight || m.docHeight || m.viewport?.h || 800;
      const h = Math.min(full, m.viewport?.h || full, w * 2.2);
      // The picture's version is its hash, as on the canvas (snapshotMeta in project.ts).
      const src = s.picture_sha ? `/api/projects/${projectId}/pictures/${encodeURIComponent(s.id)}?v=${s.picture_sha.slice(0, 12)}` : null;
      return { x: p.x, y: p.y, w, h, src };
    });
  const pictured = frames.filter((f) => f.src);
  const from = (pictured.length ? pictured : frames).sort((a, b) => a.y - b.y || a.x - b.x);
  const row = from.filter((f) => f.y < from[0].y + from[0].h / 2).sort((a, b) => a.x - b.x);

  const items: Thumb["items"] = [];
  let w = 0;
  let h = 0;
  for (const f of row.slice(0, MAX_FRAMES)) {
    const x = items.length ? w + Math.round(f.w * 0.06) : 0;
    if (items.length && (x + f.w) / Math.max(h, f.h) > MAX_RATIO) break;
    items.push({ ...f, x, y: 0 });
    w = x + f.w;
    h = Math.max(h, f.h);
  }
  return { w, h, items };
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
