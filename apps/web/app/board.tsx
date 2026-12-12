"use client";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { R } from "./mark";
import s from "./landing.module.css";

// The landing page as a small relay: frames you can drag, and a comment tool that works on
// everything you can see, this page's own headline included. Nothing is saved or sent.

const ANA = "#d6246e", SAM = "#a14a06", KIT = "#0f5c4a", YOU = "#000";
type Say = { who: string; color: string; text: string };
type Thread = { id: string; el: Element; frame?: string; fx: number; fy: number; name: string; says: Say[]; mine?: boolean };
type Box = { x: number; y: number; w: number; h: number };

// Live pages at their true size in the canvas's own units; x from the middle, y from the top.
// On phones they sit below the words instead, at mx and my.
const FRAMES = [
  { id: "empty", label: "No sailings", w: 1280, h: 800, x: -1500, y: 1390, mx: -2100, my: 980 },
  { id: "checkout", label: "Checkout", w: 1280, h: 800, x: -100, y: 1130, mx: -60, my: 980 },
  { id: "ticket", label: "Ticket", w: 390, h: 760, x: 1290, y: 1230, mx: 1300, my: 980 },
  { id: "phone-list", label: "Phone", w: 390, h: 760, x: 1500, y: 330, mx: 1000, my: 80 },
  { id: "sailings", label: "Sailings", w: 1280, h: 800, x: 130, y: 190, mx: -640, my: 80 },
];
const STARTERS = [
  { id: "cheap", frame: "sailings", find: ".sail:nth-of-type(2) .book", says: [
    { who: "Ana", color: ANA, text: "Make this one stand out. It’s the cheapest sailing of the day." },
    { who: "Kit", color: KIT, text: "Agreed, filled for this one and quiet for the rest" },
  ] },
  { id: "pay", frame: "checkout", find: ".pay", says: [{ who: "Sam", color: SAM, text: "Say what happens next" }] },
];

const nameOf = (el: Element, inFrame: boolean) => el.localName + (inFrame ? [...el.classList].map((c) => `.${c}`).join("") : "");
const cut = (t: string, n: number) => (t.length > n ? `${t.slice(0, n)}…` : t);

export function Board({ hero, children }: { hero: React.ReactNode; children: React.ReactNode }) {
  const page = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const frames = useRef<Record<string, HTMLIFrameElement | null>>({});
  const [moved, setMoved] = useState<Record<string, { dx: number; dy: number; n: number }>>({});
  const [tool, setTool] = useState<"select" | "comment">("select");
  const [threads, setThreads] = useState<Thread[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [aim, setAim] = useState<{ box: Box; name: string } | null>(null);
  const [, redraw] = useState(0);
  const top = useRef(1);

  // Where an element is on the page, looking through the frame it's in.
  const boxOf = useCallback((el: Element, frame?: string): Box | null => {
    const root = page.current?.getBoundingClientRect();
    if (!root || !el.isConnected) return null;
    const b = el.getBoundingClientRect();
    const f = frame ? frames.current[frame] : null;
    if (frame && !f) return null;
    if (!f) return { x: b.x - root.x, y: b.y - root.y, w: b.width, h: b.height };
    const o = f.getBoundingClientRect(), z = o.width / f.offsetWidth;
    return { x: o.x - root.x + b.x * z, y: o.y - root.y + b.y * z, w: b.width * z, h: b.height * z };
  }, []);

  // What's under the pointer: a frame's own element, or one of this page's.
  const under = useCallback((x: number, y: number) => {
    for (const hit of document.elementsFromPoint(x, y)) {
      if (hit.closest("[data-ui]")) continue;
      const id = hit.closest("[data-frame]")?.getAttribute("data-frame") || undefined;
      const f = id ? frames.current[id] : null;
      if (f) {
        const o = f.getBoundingClientRect(), z = o.width / f.offsetWidth;
        const el = f.contentDocument?.elementFromPoint((x - o.x) / z, (y - o.y) / z);
        if (el) return { el: el.closest("svg") || el, frame: id };
      }
      const el = hit.closest("[data-one]") || hit.closest("svg") || hit;
      return page.current?.contains(el) && el !== page.current ? { el, frame: undefined } : null;
    }
    return null;
  }, []);

  // The comments already there, once their frame has loaded.
  const starters = useCallback((id: string) => {
    const doc = frames.current[id]?.contentDocument;
    if (doc?.readyState !== "complete") return;
    const found = STARTERS.filter((t) => t.frame === id).flatMap((t) => {
      const el = doc.querySelector(t.find);
      return el ? [{ id: t.id, el, frame: id, fx: 0.8, fy: 0.15, name: nameOf(el, true), says: t.says }] : [];
    });
    setThreads((all) => [...all.filter((t) => !found.some((f) => f.id === t.id)), ...found]);
  }, []);
  useEffect(() => FRAMES.forEach((f) => starters(f.id)), [starters]);

  // Pins follow the page when it reflows.
  useLayoutEffect(() => redraw((n) => n + 1), [moved]);
  useEffect(() => {
    const ro = new ResizeObserver(() => redraw((n) => n + 1));
    if (page.current) ro.observe(page.current);
    return () => ro.disconnect();
  }, []);

  const pick = useCallback((t: "select" | "comment") => {
    setTool(t);
    setAim(null);
    setOpen(null);
    setThreads((all) => all.filter((x) => x.says.length));
  }, []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") return pick("select");
      if (e.metaKey || e.ctrlKey || e.altKey || (e.target as Element).closest?.("input, textarea")) return;
      if (e.key === "c") pick("comment");
      if (e.key === "v") pick("select");
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, [pick]);

  const point = (e: React.PointerEvent) => {
    const hit = under(e.clientX, e.clientY);
    const box = hit && boxOf(hit.el, hit.frame);
    setAim(box ? { box, name: nameOf(hit!.el, !!hit!.frame) } : null);
  };
  const drop = (e: React.MouseEvent) => {
    const hit = under(e.clientX, e.clientY);
    const box = hit && boxOf(hit.el, hit.frame);
    const root = page.current?.getBoundingClientRect();
    if (!hit || !box || !root) return;
    const id = `you${Date.now()}`;
    setThreads((all) => [...all.filter((t) => t.says.length), {
      id, ...hit, name: nameOf(hit.el, !!hit.frame), says: [], mine: true,
      fx: (e.clientX - root.x - box.x) / (box.w || 1), fy: (e.clientY - root.y - box.y) / (box.h || 1),
    }]);
    setOpen(id);
    setTool("select");
    setAim(null);
  };

  const drag = (id: string) => (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button || e.pointerType === "touch") return; // a finger scrolls the page
    e.preventDefault();
    const el = e.currentTarget, f = frames.current[id]!;
    const z = f.getBoundingClientRect().width / f.offsetWidth;
    const from = moved[id] || { dx: 0, dy: 0 }, n = ++top.current;
    const x0 = e.clientX, y0 = e.clientY;
    el.setPointerCapture(e.pointerId);
    setMoved((m) => ({ ...m, [id]: { ...from, n } }));
    const move = (p: PointerEvent) => setMoved((m) => ({ ...m, [id]: { dx: from.dx + (p.clientX - x0) / z, dy: from.dy + (p.clientY - y0) / z, n } }));
    const end = () => (el.removeEventListener("pointermove", move), el.removeEventListener("pointerup", end), el.removeEventListener("pointercancel", end));
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", end);
    el.addEventListener("pointercancel", end);
  };

  const shown = threads.find((t) => t.id === open);
  const shownBox = shown ? boxOf(shown.el, shown.frame) : aim?.box;
  return (
    <div className={s.board} ref={page}>
      <section className={s.stage} ref={stage}>
        {hero}
        <div className={s.world}>
          {FRAMES.map((f) => (
            <div
              key={f.id} data-frame={f.id} className={s.frame} onPointerDown={drag(f.id)}
              style={{ "--x": f.x, "--y": f.y, "--mx": f.mx, "--my": f.my, "--w": f.w, "--h": f.h, "--dx": moved[f.id]?.dx ?? 0, "--dy": moved[f.id]?.dy ?? 0, zIndex: moved[f.id]?.n } as React.CSSProperties}
            >
              <span className={s.label}>{f.label}</span>
              <iframe
                ref={(el) => void (frames.current[f.id] = el)} src={`/landing/frames/${f.id}.html`} title={`${f.label}, a page of an example ferry booking site`}
                tabIndex={-1} sandbox="allow-same-origin" width={f.w} height={f.h} onLoad={() => starters(f.id)}
              />
            </div>
          ))}
        </div>
      </section>
      {children}

      <div className={s.pins} data-ui>
        {shownBox && (
          <div className={aim ? `${s.aim} ${s.aiming}` : s.aim} style={{ left: shownBox.x, top: shownBox.y, width: shownBox.w, height: shownBox.h }}>
            {aim && <span>{aim.name}</span>}
          </div>
        )}
        {threads.map((t) => {
          const b = boxOf(t.el, t.frame);
          if (!b) return null;
          const x = b.x + b.w * t.fx, y = b.y + b.h * t.fy;
          if (t.frame && y > (stage.current?.offsetHeight ?? 0)) return null; // past the canvas's edge
          const first = t.says[0];
          return (
            <button
              key={t.id} type="button" className={s.pin} aria-label={first ? `Comment from ${first.who}: ${first.text}` : "Your new comment"} aria-expanded={open === t.id}
              style={{ left: Math.min(x, (page.current?.clientWidth ?? 0) - 34), top: y, "--who": first?.color ?? YOU } as React.CSSProperties}
              onClick={() => (pick("select"), setOpen(open === t.id ? null : t.id))}
            >
              <span>{(first?.who ?? "You")[0]}</span>
            </button>
          );
        })}
        {shown && shownBox && (
          <Card
            key={shown.id} t={shown} width={page.current?.clientWidth ?? 0} x={shownBox.x + shownBox.w * shown.fx} y={shownBox.y + shownBox.h * shown.fy}
            onSay={(text) => setThreads((all) => all.map((t) => (t.id === shown.id ? { ...t, says: [...t.says, { who: "You", color: YOU, text }] } : t)))}
            onClose={() => pick("select")}
            onRemove={() => (setThreads((all) => all.filter((t) => t.id !== shown.id)), setOpen(null))}
          />
        )}
      </div>

      {tool === "comment" && <div className={s.over} data-ui onPointerMove={point} onPointerLeave={() => setAim(null)} onClick={drop} />}
      <div className={s.tools} role="toolbar" aria-label="Try relay on this page" data-ui>
        <button type="button" aria-pressed={tool === "select"} title="Select (V)" aria-label="Select" onClick={() => pick("select")}>
          <svg viewBox="0 0 24 24"><path d="M4 4l7 17 2.5-7.5L21 11z" /></svg>
        </button>
        <button type="button" aria-pressed={tool === "comment"} title="Comment (C)" onClick={() => pick(tool === "comment" ? "select" : "comment")}>
          <svg viewBox="0 0 24 24"><path d="M21 11.5a8.5 8.5 0 0 1-12.3 7.6L3 21l1.9-5.7A8.5 8.5 0 1 1 21 11.5z" /></svg>
          {tool === "comment" ? "Click anything" : <span>Comment<span className={s.wide}> on this page</span></span>}
        </button>
      </div>
    </div>
  );
}

function Card({ t, x, y, width, onSay, onClose, onRemove }: { t: Thread; x: number; y: number; width: number; onSay: (text: string) => void; onClose: () => void; onRemove: () => void }) {
  const [text, setText] = useState("");
  const [copied, setCopied] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => void (t.mine && field.current?.focus({ preventScroll: true })), [t.mine]);
  const send = () => {
    if (!text.trim()) return;
    onSay(text.trim());
    setText("");
  };
  // As relay's own Copy for AI agent words it, for the part that's true of this page.
  const copy = async () => {
    // This page's own class names mean nothing outside it, and its headline is a tag per letter.
    const html = cut(t.frame ? t.el.outerHTML : t.el.matches("h1") ? `<h1>${t.el.textContent}</h1>` : t.el.outerHTML.replace(/ (class|style|data-one)="[^"]*"/g, ""), 600);
    const prompt = `Please address this design feedback in this project's code.\n\n${t.says.map((m) => `> **${m.who}:** ${m.text}`).join("\n>\n")}\n\n## Where\n\n- Page: ${t.frame ? `https://tideline.example/${t.frame}` : location.origin + "/"}\n- Element: ${t.name}${t.el.textContent?.trim() ? `, which reads "${cut(t.el.textContent.trim(), 80)}"` : ""}\n\n\`\`\`html\n${html}\n\`\`\`\n`;
    await navigator.clipboard.writeText(prompt).then(() => setCopied(true), () => {});
    setTimeout(() => setCopied(false), 1600);
  };
  const w = Math.min(288, width - 24);
  // Above the toolbar, when there's room to move up.
  const box = useRef<HTMLDivElement>(null);
  const want = width < 700 ? y + 12 : y - 34;
  const [topAt, setTopAt] = useState(want);
  useLayoutEffect(() => {
    const el = box.current!, page = el.parentElement!.getBoundingClientRect().y;
    setTopAt(Math.max(Math.min(want, innerHeight - 88 - el.offsetHeight - page), 12 - page));
  }, [want, t.says.length]);
  const right = x + 44 + w < width - 12;
  return (
    <div ref={box} className={s.card} role="dialog" aria-label={`Comment on ${t.name}`} style={{ width: w, left: right ? x + 44 : Math.max(12, Math.min(x - w - 12, width - w - 12)), top: topAt }}>
      <header>
        <b>Comment</b><code>{t.name}</code>
        <button type="button" aria-label="Close" onClick={onClose}>&times;</button>
      </header>
      {t.says.map((m, i) => (
        <div key={i} className={s.say}>
          <i style={{ background: m.color }}>{m.who[0]}</i>
          <p><b>{m.who}</b>{m.text}</p>
        </div>
      ))}
      <form onSubmit={(e) => (e.preventDefault(), send())}>
        <textarea
          ref={field} rows={t.says.length ? 1 : 2} value={text} maxLength={400} onChange={(e) => setText(e.target.value)} aria-label={t.says.length ? "Reply" : "Comment"} placeholder={t.says.length ? "Reply" : "What would you change?"}
          onKeyDown={(e) => e.key === "Enter" && !e.shiftKey && (e.preventDefault(), send())}
        />
        <button disabled={!text.trim()}>{t.says.length ? "Reply" : "Comment"}</button>
      </form>
      {t.says.length > 0 && (
        <footer>
          <button type="button" onClick={copy}>{copied ? "Copied" : "Copy for AI agent"}</button>
          {t.mine && <button type="button" onClick={onRemove}>Delete</button>}
          {t.says.some((m) => m.who === "You") && <small>Only you can see this one. On a real canvas, your team would.</small>}
        </footer>
      )}
    </div>
  );
}

export const Giant = ({ className }: { className?: string }) => (
  <svg className={className} viewBox="317 384 532 505" aria-hidden="true"><path d={R} fill="currentColor" fillRule="evenodd" /></svg>
);
