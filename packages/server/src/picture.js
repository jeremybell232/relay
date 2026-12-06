// Taking a picture of a snapshot page, over the Chrome DevTools protocol. Shared by the
// relay CLI (the Chrome installed on your machine) and relay cloud (headless Chromium
// in a function), so pictures come out the same wherever they're taken.
//
// `cdp` is { send(method, params) → result, on(event, fn) → off }, for one page target.

export const PICTURE_VERSION = 2; // bump to re-render every picture after changing how they're taken

// Puts scrolled containers and iframes back where they were captured, waits for fonts
// and images, and returns the page's full height.
export const SETTLE = `(async () => {
  const restore = async (d) => {
    for (const el of d.querySelectorAll("[data-relay-scroll-el]")) {
      const [x, y] = el.dataset.relayScrollEl.split(",").map(Number);
      el.scrollLeft = x; el.scrollTop = y;
    }
    for (const f of d.querySelectorAll("iframe[data-relay-scroll]")) {
      if (f.contentDocument?.readyState !== "complete") await new Promise((r) => { f.addEventListener("load", r, { once: true }); setTimeout(r, 2000); });
      try {
        const [x, y] = f.dataset.relayScroll.split(",").map(Number);
        f.contentWindow.scrollTo(x, y);
        await restore(f.contentDocument);
      } catch {}
    }
  };
  await restore(document);
  // Entrance animations and transitions (a list fading and sliding in) would be caught
  // halfway, while the canvas outlines elements where they end up: jump them to the end.
  // Endless ones (spinners) go back to their start instead, which can't be finished.
  const settleMotion = (d) => {
    for (const a of d.getAnimations ? d.getAnimations() : []) {
      try {
        a.finish();
      } catch {
        try { a.currentTime = 0; a.pause(); } catch {}
      }
    }
    for (const f of d.querySelectorAll("iframe")) try { f.contentDocument && settleMotion(f.contentDocument); } catch {}
  };
  settleMotion(document);
  await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 3000))]);
  await Promise.all([...document.images].map((i) => i.decode().catch(() => {})));
  return Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0);
})()`;

// Where a snapshot given as HTML is "served" from: never fetched, answered in-process.
const RENDER_URL = "https://snapshot.relay.invalid/";
const CSP = "default-src 'none'; style-src 'unsafe-inline' data:; img-src data: blob:; font-src data:; media-src data: blob:; script-src 'none'";

/**
 * @param {{ send: (m: string, p?: object) => Promise<any>, on: (e: string, fn: (p: any) => void) => () => void }} cdp
 * @param {{ url?: string, html?: string | Buffer, meta: any }} what  a URL to load, or the page itself
 * @returns {Promise<{ data: Buffer, w: number, h: number, r: number }>} a webp
 */
export async function takePicture(cdp, { url, html, meta }) {
  const w = Math.max(320, Math.min(4000, meta?.viewport?.w || 1280));
  const h0 = Math.max(200, meta?.viewport?.h || meta?.docHeight || 800);
  await cdp.send("Page.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: w, height: h0, deviceScaleFactor: 1, mobile: false });
  let offFetch = () => {};
  if (html != null) {
    // Every request is answered here: the page itself, and nothing else (a snapshot
    // carries its styles, images and fonts inline; anything else stays offline).
    const body = Buffer.from(html).toString("base64");
    offFetch = cdp.on("Fetch.requestPaused", (e) => {
      if (e.request.url === RENDER_URL)
        cdp.send("Fetch.fulfillRequest", {
          requestId: e.requestId,
          responseCode: 200,
          responseHeaders: [{ name: "Content-Type", value: "text/html; charset=utf-8" }, { name: "Content-Security-Policy", value: CSP }],
          body,
        }).catch(() => {});
      else cdp.send("Fetch.failRequest", { requestId: e.requestId, errorReason: "BlockedByClient" }).catch(() => {});
    });
    await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
  }
  try {
    const loaded = new Promise((resolve) => {
      const t = setTimeout(done, 10000);
      const off = cdp.on("Page.loadEventFired", done);
      function done() {
        clearTimeout(t);
        off();
        resolve();
      }
    });
    await cdp.send("Page.navigate", { url: html != null ? RENDER_URL : url });
    await loaded;
    const { result } = await cdp.send("Runtime.evaluate", { expression: SETTLE, awaitPromise: true, returnByValue: true });
    const h = Math.max(100, Math.min(16000, Math.round(result?.value || meta?.docHeight || h0)));
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false });
    await cdp.send("Runtime.evaluate", { expression: SETTLE, awaitPromise: true }); // re-settle at the full height
    const { data } = await cdp.send("Page.captureScreenshot", { format: "webp", quality: 82, clip: { x: 0, y: 0, width: w, height: h, scale: 1 } });
    return { data: Buffer.from(data, "base64"), w, h, r: PICTURE_VERSION };
  } finally {
    offFetch();
    if (html != null) await cdp.send("Fetch.disable").catch(() => {});
  }
}
