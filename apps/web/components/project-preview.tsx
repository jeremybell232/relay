import type { Thumb } from "@/lib/project-thumb";

// The first page of a project, as its canvas lays it out, shrunk to fit its box
// (styles: .dash-thumb in globals.css).
export function Preview({ thumb }: { thumb: Thumb | null }) {
  if (!thumb) return <div className="dash-thumb" />;
  const pct = (v: number, of: number) => `${(v / of) * 100}%`;
  return (
    <div className="dash-thumb">
      <div className="dash-thumb-board" style={{ "--ratio": thumb.w / thumb.h } as React.CSSProperties}>
        {thumb.items.map((it, i) => (
          <div key={i} className="dash-thumb-snap" style={{ left: pct(it.x, thumb.w), top: pct(it.y, thumb.h), width: pct(it.w, thumb.w), height: pct(it.h, thumb.h) }}>
            {it.src && <img src={it.src} alt="" loading="lazy" decoding="async" draggable={false} />}
          </div>
        ))}
      </div>
    </div>
  );
}
