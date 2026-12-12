"use client";
import { useEffect } from "react";

// Everything on the landing page that moves by script, ported from FreshCut's: the product
// picture rising over the hero, the headline's lines, the drifting characters, the cards
// and steps playing as they're reached, and the dots in the closing panel.
export function LandingMotion() {
  useEffect(() => {
    const page = document.querySelector<HTMLElement>(".landing");
    if (!page) return;
    const $ = <T extends Element = HTMLElement>(q: string) => page.querySelector<T>(q)!;
    const $$ = <T extends Element = HTMLElement>(q: string, on: Element = page) => [...on.querySelectorAll<T>(q)];
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const stop = new AbortController(), { signal } = stop;
    const undo: (() => void)[] = [];
    const seen = (el: Element, fn: (on: boolean) => void, threshold = 0) => { const o = new IntersectionObserver((es) => fn(es[es.length - 1].isIntersecting), { threshold }); o.observe(el); undo.push(() => o.disconnect()); return o; };
    const sized = (el: Element, fn: () => void) => { const o = new ResizeObserver(fn); o.observe(el); undo.push(() => o.disconnect()); };
    // One animation frame loop, stopped for good when the page goes.
    const loop = (fn: (now: number) => boolean | void) => {
      let raf = 0;
      const tick = (now: number) => { raf = fn(now) === false || signal.aborted ? 0 : requestAnimationFrame(tick); };
      undo.push(() => cancelAnimationFrame(raf));
      return { start: () => { if (!raf && !signal.aborted) raf = requestAnimationFrame(tick); }, stop: () => { cancelAnimationFrame(raf); raf = 0; } };
    };
    // Draws while its box is on screen and the tab is showing; one still frame under reduced motion.
    const drawing = (box: Element, size: () => void, draw: (ms: number) => void, gap: number) => {
      let last = 0, on = false;
      const l = loop((now) => { if (now - last >= gap) { last = now; draw(now); } });
      const run = () => { if (still) draw(6000); else if (on && !document.hidden) l.start(); else l.stop(); };
      sized(box, () => { size(); draw(still ? 6000 : last); });
      seen(box, (v) => { on = v; run(); });
      document.addEventListener("visibilitychange", run, { signal });
    };
    const dpr = () => Math.min(2, devicePixelRatio || 1);
    const fit = (cv: HTMLCanvasElement, box: HTMLElement) => {
      const w = box.clientWidth, h = box.clientHeight, d = dpr();
      cv.width = Math.round(w * d); cv.height = Math.round(h * d);
      cv.getContext("2d")!.setTransform(d, 0, 0, d, 0, 0);
      return [w, h];
    };

    const hero = $(".hero"), mark = $<SVGSVGElement>(".hero-mark"), copy = $(".hero-body"), line = $("h1 > span:last-child");

    // The fan starts just past the end of the headline, wherever that lands.
    const wire = () => {
      const keep = [copy.style.transform, mark.style.transform];
      copy.style.transform = mark.style.transform = "none";
      const m = mark.getScreenCTM(), r = document.createRange();
      r.selectNodeContents(line);
      const b = r.getBoundingClientRect();
      [copy.style.transform, mark.style.transform] = keep;
      if (!m || !b.width) return;
      const o = new DOMPoint(b.right + 20, b.top + b.height * 0.56).matrixTransform(m.inverse());
      const dot = $(".hm-origin"); dot.setAttribute("cx", o.x.toFixed(1)); dot.setAttribute("cy", o.y.toFixed(1));
      for (const p of $$<SVGPathElement>("[data-to]", mark)) {
        const [x, y] = p.dataset.to!.split(",").map(Number), dx = x - o.x;
        p.setAttribute("d", `M${o.x.toFixed(1)} ${o.y.toFixed(1)} C${(o.x + dx * 0.5).toFixed(1)} ${o.y.toFixed(1)} ${(x - dx * 0.35).toFixed(1)} ${y} ${x} ${y}`);
      }
    };
    wire();
    document.fonts.ready.then(() => { if (!signal.aborted) wire(); });
    addEventListener("resize", wire, { signal });

    // A soft light trails the pointer along the lines.
    if (!matchMedia("(hover: none)").matches) {
      const spot = $(".hm-spot"), dot = $(".hm-spot-c");
      let tx = 0, ty = 0, x: number | null = null, y = 0, show = 0, want = 0;
      const l = loop(() => {
        const k = still ? 1 : 0.07;
        x! += (tx - x!) * k; y += (ty - y) * k; show += (want - show) * (still ? 1 : 0.06);
        dot.setAttribute("cx", x!.toFixed(1)); dot.setAttribute("cy", y.toFixed(1)); spot.setAttribute("opacity", show.toFixed(3));
        return Math.abs(tx - x!) + Math.abs(ty - y) > 0.3 || Math.abs(want - show) > 0.004;
      });
      hero.addEventListener("pointermove", (e) => {
        const m = mark.getScreenCTM(); if (!m) return;
        const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
        tx = p.x; ty = p.y; want = 1;
        if (x === null) { x = tx; y = ty; }
        l.start();
      }, { signal });
      hero.addEventListener("pointerleave", () => { want = 0; if (x !== null) l.start(); }, { signal });
    }

    // Scrolling slides the picture up over the hero while the headline fades.
    if (!still) {
      const pin = $(".pin"), stage = $(".pin-stage"), shot = $(".shot"), card = $(".shot-card"), nav = $(".hero nav"), ext = $(".hero-ext");
      const phone = matchMedia("(max-width: 640px)");
      let lift = 0, end = 0, queued = false;
      const update = () => {
        queued = false;
        if (phone.matches || signal.aborted) return;
        const p = Math.min(1, Math.max(0, -pin.getBoundingClientRect().top / (pin.offsetHeight - innerHeight)));
        shot.style.transform = `translateY(${(-lift * p).toFixed(1)}px)`;
        ext.style.height = `${(1 + Math.max(0, (end - hero.offsetHeight) * p)).toFixed(2)}px`;
        const gone = Math.max(0, 1 - p * 1.6);
        for (const el of [copy, mark]) { el.style.transform = `scale(${(1 - 0.14 * p).toFixed(4)})`; el.style.opacity = gone.toFixed(3); }
        copy.style.visibility = gone ? "" : "hidden"; // nothing to tab to behind the picture
      };
      const measure = () => {
        for (const el of [shot, copy, mark]) { el.style.transform = ""; el.style.opacity = ""; }
        copy.style.visibility = ""; card.style.height = "";
        ext.style.top = `${hero.offsetHeight - 1}px`;
        if (phone.matches) { ext.style.height = `${1 + Math.max(0, shot.offsetTop + shot.offsetHeight - hero.offsetHeight)}px`; return; }
        // As tall as fits under the bar, but never so tall that the picture loses its right side.
        const under = nav.offsetTop + nav.offsetHeight + 12;
        card.style.height = `${Math.round(Math.min(card.offsetWidth * (1616 / 2688), innerHeight - under - (shot.offsetHeight - card.offsetHeight)))}px`;
        lift = Math.max(0, shot.getBoundingClientRect().bottom - stage.getBoundingClientRect().bottom - 1);
        end = shot.offsetTop + shot.offsetHeight - lift;
        update();
      };
      addEventListener("scroll", () => { if (!queued) { queued = true; requestAnimationFrame(update); } }, { passive: true, signal });
      addEventListener("resize", measure, { signal });
      measure();
    }

    // Drifting characters behind the hero, faint behind the copy.
    {
      const cv = $<HTMLCanvasElement>(".hero-ascii"), ctx = cv.getContext("2d")!, RAMP = "    ..::-=+*", CELL = 14;
      const atlas = document.createElement("canvas");
      let cols = 0, rows = 0, gw = 1;
      const size = () => {
        const [w, h] = fit(cv, hero), d = dpr();
        cols = Math.ceil(w / CELL) + 1; rows = Math.ceil(h / CELL) + 1; gw = Math.ceil(CELL * d);
        atlas.width = gw * RAMP.length; atlas.height = gw;
        const a = atlas.getContext("2d")!;
        a.setTransform(d, 0, 0, d, 0, 0); a.font = `12px ${getComputedStyle(page).getPropertyValue("--mono")}`; a.textBaseline = "top"; a.fillStyle = "#5c5344";
        [...RAMP].forEach((c, i) => a.fillText(c, (i * gw) / d, 0));
      };
      const draw = (ms: number) => {
        const s = ms / 1000;
        ctx.clearRect(0, 0, cv.width, cv.height);
        for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
          const v = Math.sin(x * 0.09 + s * 0.5) + Math.sin(y * 0.13 - s * 0.35) + Math.sin((x + y) * 0.05 + s * 0.25) + Math.sin(Math.hypot(x - cols * 0.7, y - rows * 0.3) * 0.12 - s * 0.6);
          const k = Math.max(0, Math.min(RAMP.length - 1, Math.floor(((v + 4) / 8) * RAMP.length)));
          if (RAMP[k] === " ") continue;
          ctx.globalAlpha = (0.05 + (k / RAMP.length) * 0.24) * Math.min(1, Math.max(0.12, (x / cols - 0.25) / 0.5));
          ctx.drawImage(atlas, k * gw, 0, gw, gw, x * CELL, y * CELL, CELL, CELL);
        }
      };
      document.fonts.ready.then(() => { if (!signal.aborted) drawing(hero, size, draw, 42); });
    }

    // Cards play once as they're reached, then lean toward the pointer.
    page.classList.add("js");
    for (const card of $$(".bc")) {
      $$(".rows li", card).forEach((li, i) => li.style.setProperty("--i", String(i)));
      const play = () => {
        card.classList.add("in");
        if (still) return;
        for (const el of $$("[data-count]", card)) {
          const to = +el.dataset.count!, t0 = performance.now() + 550;
          loop((now) => { const k = Math.min(1, Math.max(0, (now - t0) / 1600)); el.textContent = String(Math.round(to * (1 - (1 - k) ** 3))); return k < 1; }).start();
        }
      };
      if (still) play();
      else { const o = seen(card, (on) => { if (on) { o.disconnect(); play(); } }, 0.3); }
      const art = $$(".bc-art", card)[0], blob = $$(".bc-ring i", card)[0], G = 6;
      sized(card, () => {
        const set = (k: string, full: number, grow: number) => card.style.setProperty(k, ((full + grow) / full).toFixed(4));
        set("--sx", card.offsetWidth, 2 * G); set("--sy", card.offsetHeight, 2 * G); set("--fx", art.offsetWidth, 2 * G); set("--fy", art.offsetHeight, G);
      });
      let x = 0, y = 0, tx = 0, ty = 0;
      const put = () => { blob.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`; };
      const l = loop(() => { x += (tx - x) * 0.045; y += (ty - y) * 0.045; put(); return Math.abs(tx - x) + Math.abs(ty - y) > 0.5; });
      const at = (e: PointerEvent) => { const r = card.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
      card.addEventListener("pointerenter", (e) => { [x, y] = [tx, ty] = at(e); put(); }, { signal });
      card.addEventListener("pointerleave", () => card.style.removeProperty("--tilt"), { signal });
      card.addEventListener("pointermove", (e) => {
        [tx, ty] = at(e);
        const ax = -((ty / card.offsetHeight) * 2 - 1) * 5, ay = ((tx / card.offsetWidth) * 2 - 1) * 7, a = Math.hypot(ax, ay);
        card.style.setProperty("--tilt", a < 0.01 ? "0 1 0 0deg" : `${(ax / a).toFixed(3)} ${(ay / a).toFixed(3)} 0 ${a.toFixed(2)}deg`);
        if (still) { x = tx; y = ty; put(); } else l.start();
      }, { signal });
    }

    // The three steps take turns, and hold while you're pointing at them or tabbing through.
    {
      const sec = $(".route"), list = $(".route-tabs"), tabs = $$("[role=tab]", sec), panels = $$("[role=tabpanel]", sec);
      const DUR = 7000, OPEN = 420;
      let cur = 0, elapsed = 0, last = 0, started = still, on = false, held = false;
      if (still) sec.classList.add("still");
      for (const p of panels) $$(".rows li", p).forEach((li, i) => li.style.setProperty("--i", String(i)));
      const bar = (i: number) => $$(".prog", tabs[i])[0];
      const show = (i: number, focus = false) => {
        cur = i; elapsed = 0; started = true; // a tab picked before the section is fully in view stays picked
        tabs.forEach((t, k) => { t.setAttribute("aria-selected", String(k === i)); t.tabIndex = k === i ? 0 : -1; if (!still) bar(k).style.transform = "scaleX(0)"; });
        panels.forEach((p, k) => { p.hidden = k !== i; p.classList.remove("in"); });
        void panels[i].offsetWidth; // so the panel plays from its start
        panels[i].classList.add("in");
        if (focus) tabs[i].focus();
      };
      const l = loop((now) => {
        elapsed += now - last; last = now;
        const k = Math.min(1, Math.max(0, (elapsed - OPEN) / (DUR - OPEN)));
        bar(cur).style.transform = `scaleX(${k})`;
        if (k >= 1) show((cur + 1) % tabs.length);
      });
      const run = () => { l.stop(); if (still || !on || held || document.hidden) return; last = performance.now(); l.start(); };
      const hold = (v: boolean) => { held = v; run(); };
      tabs.forEach((t, i) => {
        t.addEventListener("click", () => show(i), { signal });
        t.addEventListener("keydown", (e) => {
          const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
          const to = step ? (cur + step + tabs.length) % tabs.length : e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : -1;
          if (to >= 0) { e.preventDefault(); show(to, true); }
        }, { signal });
      });
      list.addEventListener("pointerenter", () => hold(true), { signal });
      list.addEventListener("pointerleave", () => hold(false), { signal });
      sec.addEventListener("focusin", (e) => { if ((e.target as Element).matches(":focus-visible")) hold(true); }, { signal });
      sec.addEventListener("focusout", (e) => { if (!sec.contains(e.relatedTarget as Node)) hold(false); }, { signal });
      document.addEventListener("visibilitychange", run, { signal });
      if (still) panels[0].classList.add("in");
      seen(sec, (v) => { on = v; if (v && !started) show(0); run(); }, 0.35);
    }

    // Soft shapes moving through a screen of dots, kept clear of the copy.
    {
      const box = $(".closer"), cv = $<HTMLCanvasElement>(".closer-dots"), ctx = cv.getContext("2d")!, STEP = 9, NB = 24;
      const BLOBS = [[0.14, 0.82, 0.16, 0.2, 0.16, 0.11, 0], [0.42, 0.98, 0.26, 0.14, 0.2, 0.08, 2], [0.8, 0.8, 0.18, 0.22, 0.18, 0.1, 4], [0.93, 0.25, 0.08, 0.24, 0.14, 0.09, 1], [0.06, 0.18, 0.08, 0.18, 0.12, 0.12, 3]];
      const FROM = [186, 168, 140], TO = [140, 134, 124]; // beige to grey, left to right
      let W = 0, H = 0;
      drawing(box, () => { [W, H] = fit(cv, box); }, (ms) => {
        const t = ms / 1000, M = Math.max(W, H);
        ctx.clearRect(0, 0, W, H);
        const blobs = BLOBS.map(([x, y, ax, ay, r, s, p]) => [(x + ax * Math.sin(t * s * 6.283 + p)) * W, (y + ay * Math.cos(t * s * 5.1 + p * 1.3)) * H, (r * M) ** 2]);
        const bands = Array.from({ length: NB }, () => new Path2D());
        for (let y = STEP / 2; y < H; y += STEP) for (let x = STEP / 2; x < W; x += STEP) {
          let v = 0.14 * Math.sin(x * 0.014 + t * 0.7) * Math.sin(y * 0.022 - t * 0.55) + 0.06 * Math.sin((x + y) * 0.03 - t * 1.1);
          for (const [bx, by, r2] of blobs) v += Math.exp(-((x - bx) ** 2 + (y - by) ** 2) / r2);
          v *= Math.min(1, Math.max(0.08, (Math.hypot((x - W / 2) / (W * 0.34), (y - H * 0.42) / (H * 0.42)) - 0.55) / 0.6));
          const k = Math.min(1, Math.max(0, (v - 0.3) / 0.55));
          if (k < 0.04) continue;
          const r = 2.7 * Math.sqrt(k), b = bands[Math.min(NB - 1, Math.floor((x / W) * NB))];
          b.moveTo(x + r, y); b.arc(x, y, r, 0, 6.283);
        }
        bands.forEach((b, i) => { ctx.fillStyle = `rgba(${FROM.map((c, j) => Math.round(c + ((TO[j] - c) * i) / (NB - 1))).join(",")},.38)`; ctx.fill(b); });
      }, 33);
    }

    return () => { stop.abort(); undo.forEach((f) => f()); };
  }, []);
  return null;
}
