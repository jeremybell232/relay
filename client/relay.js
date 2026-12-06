// relay toolbar — drop into any local page:
//   <script src="http://localhost:4400/relay.js" defer></script>
// Freezes the current DOM (styles and assets inlined, scripts stripped) and
// posts it to the relay server, which puts it on the canvas.
(() => {
  // Inside relay's own tablet/mobile preview frame: no second toolbar, but let ⌥⇧S
  // reach the real one in the page around it.
  if (window.name === "relay-device") {
    addEventListener(
      "keydown",
      (e) => {
        if (e.altKey && e.shiftKey && e.code === "KeyS") {
          e.preventDefault();
          parent.relay?.snap();
        }
      },
      true,
    );
    return;
  }
  if (window.__relay) return;
  window.__relay = true;

  // "local": served by a relay on this computer, which saves the snaps. "cloud": served
  // by relay cloud (apps/web/scripts/sync-canvas.mjs switches it), where the toolbar
  // connects to a project with a capture token and uploads snaps itself. "extension":
  // injected by relay's browser extension (apps/extension/build.mjs switches it), which
  // connects, uploads and fetches other sites' files through its background worker.
  const MODE = "local";
  const CLOUD = MODE !== "local";
  const EXT = MODE === "extension";
  const SERVER = EXT ? "__RELAY_CLOUD__" : document.currentScript ? new URL(document.currentScript.src).origin : "http://localhost:4400";
  // <script src=".../relay.js" data-project="<id>">: the project to suggest when connecting.
  const PROJECT_HINT = document.currentScript?.dataset.project || null;
  const MAX_ASSET = 2 * 1024 * 1024;
  const HOST_ID = "__relay-toolbar";
  // In the extension: false once the extension has been reloaded or updated under us.
  const extAlive = () => {
    try {
      return !!chrome.runtime?.id;
    } catch {
      return false;
    }
  };
  // The canvas tab's name; the canvas page names itself the same way.
  const CANVAS_TAB = `relay-canvas-${new URL(SERVER).port || "80"}`;

  // ---------------------------------------------------------------- capture

  const abs = (u, base = location.href) => {
    try {
      return new URL(u, base).href;
    } catch {
      return u;
    }
  };

  // The extension's background worker can fetch what the page itself may not: other
  // sites' stylesheets, fonts and images that don't allow it (CORS), and a local
  // file's neighbours (a file:// page can't read any other file).
  const viaExtension = (url, as) =>
    EXT && /^(https?|file):/.test(url)
      ? chrome.runtime
          .sendMessage({ type: "fetch", url, as })
          .then((r) => (r && r.data) || null)
          .catch(() => null)
      : Promise.resolve(null);

  const assetCache = new Map();
  const inlineAsset = (url) => {
    if (!/^(https?|file):/.test(url)) return Promise.resolve(url);
    if (!assetCache.has(url)) {
      assetCache.set(
        url,
        // The extension first: it also shrinks oversized images.
        (EXT ? viaExtension(url, "dataurl") : Promise.resolve(null)).then((d) => d || pageFetchAsset(url)),
      );
    }
    return assetCache.get(url);
  };
  const pageFetchAsset = (url) =>
    fetch(url, { mode: "cors", credentials: "same-origin" })
      .then((r) => (r.ok ? r.blob() : Promise.reject()))
      .then((blob) =>
        blob.size > MAX_ASSET
          ? url
          : new Promise((resolve) => {
              const fr = new FileReader();
              fr.onload = () => resolve(fr.result);
              fr.onerror = () => resolve(url);
              fr.readAsDataURL(blob);
            }),
      )
      .catch(() => url);

  const frameDoc = (el) => {
    try {
      const fd = el.contentDocument;
      return fd && fd.documentElement && fd.URL !== "about:blank" ? fd : null;
    } catch {
      return null; // cross-origin
    }
  };

  // The canvas shows the whole page at full height, where 100vh would mean "the whole
  // page". Freeze viewport-relative units to the pixel sizes they had when captured.
  const VP_RE = /(?<![\w.-])(-?(?:\d+\.?\d*|\.\d+))([sld]?)(vh|vmin|vmax)\b/gi; // not inside names like .h-100vh
  const freezeViewportUnits = (css, win = window) =>
    css.replace(VP_RE, (m, n, _, unit) => {
      const u = unit.toLowerCase();
      const { innerWidth: w, innerHeight: h } = win;
      const base = u === "vh" ? h : u === "vmin" ? Math.min(w, h) : Math.max(w, h);
      return `${+((parseFloat(n) * base) / 100).toFixed(2)}px`;
    });

  const URL_RE = /url\(\s*(['"]?)([^'")]+)\1\s*\)/g;

  // Fonts: a site's CSS often declares hundreds of @font-face rules (every weight, and
  // every alphabet's subset, of every family; several weights of a variable font even
  // point at the same file). Copying them all can make a snapshot tens of MB. The
  // browser only downloaded the ones the page uses, so keep just those: the faces in
  // document.fonts that loaded, each with only its best file (see bestFormat).
  const unquote = (v) => String(v || "").trim().replace(/^["']|["']$/g, "");
  const fontKey = (family, weight, style, range) =>
    [unquote(family).toLowerCase(), weight || "normal", style || "normal", String(range || "U+0-10FFFF").replace(/\s+/g, "").toUpperCase()].join("|");
  function usedFonts(d) {
    const keys = new Set();
    const families = new Set();
    let seen = false;
    try {
      for (const f of d.fonts || []) {
        seen = true;
        if (f.status !== "loaded" && f.status !== "loading") continue;
        keys.add(fontKey(f.family, f.weight, f.style, f.unicodeRange));
        families.add(unquote(f.family).toLowerCase());
      }
    } catch {}
    return seen ? { keys, families } : null;
  }
  const FACE_RE = /@font-face\s*\{[^{}]*\}/gi;
  const faceOf = (block) => {
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(block);
      const st = sheet.cssRules[0] && sheet.cssRules[0].style;
      if (!st) return null;
      const g = (prop) => st.getPropertyValue(prop);
      return { family: unquote(g("font-family")).toLowerCase(), key: fontKey(g("font-family"), g("font-weight"), g("font-style"), g("unicode-range")) };
    } catch {
      return null;
    }
  };
  // Commas between src entries, not inside url(...) or quotes.
  const splitList = (list) => {
    const out = [];
    let depth = 0;
    let quote = "";
    let cur = "";
    for (const ch of list) {
      if (quote) quote = ch === quote ? "" : quote;
      else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === "(") depth++;
      else if (ch === ")") depth--;
      else if (ch === "," && !depth) {
        out.push(cur);
        cur = "";
        continue;
      }
      cur += ch;
    }
    return [...out, cur];
  };
  // Of a face's files, only the best format every current browser reads: woff2, else
  // woff, else ttf/otf (never eot or svg fonts, which only very old browsers used).
  const FORMATS = [/woff2/i, /\bwoff\b(?!2)|\.woff(?!2)/i, /truetype|opentype|\.ttf|\.otf|font-sfnt/i];
  const bestFormat = (block) =>
    block.replace(/(\bsrc\s*:)([^;}]*)/i, (m, key, list) => {
      const parts = splitList(list);
      const local = parts.filter((p) => /^\s*local\(/i.test(p));
      for (const re of FORMATS) {
        const hit = parts.filter((p) => !/^\s*local\(/i.test(p) && !/embedded-opentype|\.eot\b|format\(\s*["']?svg/i.test(p) && re.test(p));
        if (hit.length) return key + [...local, hit[0]].join(",");
      }
      return m;
    });
  function pruneFonts(css, used) {
    if (!used || !/@font-face/i.test(css)) return css;
    const faces = [...css.matchAll(FACE_RE)].map((m) => ({ block: m[0], face: faceOf(m[0]) }));
    // A family the page uses whose faces we can't match up exactly: keep all of them,
    // rather than risk losing the font.
    const matched = new Set(faces.filter((f) => f.face && used.keys.has(f.face.key)).map((f) => f.face.family));
    const keep = (f) => !f.face || used.keys.has(f.face.key) || (used.families.has(f.face.family) && !matched.has(f.face.family));
    let i = 0;
    return css.replace(FACE_RE, () => {
      const f = faces[i++];
      return keep(f) ? bestFormat(f.block) : "";
    });
  }

  // Make every url() absolute against `base`, then swap in data URIs where we can.
  const inlineCssUrls = async (css, base) => {
    const urls = new Set();
    css = css.replace(URL_RE, (m, q, u) => {
      if (u.startsWith("data:") || u.startsWith("#")) return m;
      const a = abs(u, base);
      urls.add(a);
      return `url("${a}")`;
    });
    const map = new Map(await Promise.all([...urls].map(async (u) => [u, await inlineAsset(u)])));
    return css.replace(/url\("([^"]+)"\)/g, (m, u) => (map.has(u) ? `url("${map.get(u)}")` : m));
  };

  // Text of a stylesheet, reading cssRules so CSS-in-JS rules added via
  // insertRule are included. Returns null when the sheet is cross-origin.
  const sheetText = (sheet, links, docBase) => {
    let rules;
    try {
      rules = sheet.cssRules;
    } catch {
      return null;
    }
    const base = sheet.href || docBase;
    let out = "";
    for (const rule of rules) {
      // type 3 = @import; instanceof would fail for sheets from an iframe's realm.
      if (rule.type === 3) {
        const inner = rule.styleSheet && sheetText(rule.styleSheet, links, base);
        const media = rule.media && rule.media.mediaText;
        if (inner == null) links.push({ href: abs(rule.href, base), media });
        else out += media ? `@media ${media} {\n${inner}\n}\n` : inner + "\n";
      } else {
        // Relative url()s are relative to the sheet, not the page — fix that up front.
        out += rule.cssText.replace(URL_RE, (m, q, u) => (u.startsWith("data:") ? m : `url("${abs(u, base)}")`)) + "\n";
      }
    }
    return out;
  };

  // A stylesheet's CSS as written, which is what a snapshot should keep. Writing it back
  // out through the CSSOM (sheetText) loses declarations: Chrome serialises a shorthand
  // that uses var() and is then partly overridden, like
  //   background: var(--panel-bg); background-clip: padding-box;
  // as empty longhands ("background-color: ;"), so that background simply disappears.
  // So the source text is used: a <style>'s contents, or a stylesheet file fetched again.
  // Only when the page has changed its styles from script (CSS-in-JS inserting rules, so
  // the rules no longer match the text) does it fall back to the CSSOM.
  const sourceCache = new Map();
  const fetchText = (url) => {
    if (!sourceCache.has(url))
      sourceCache.set(
        url,
        fetch(url, { credentials: "same-origin" })
          .then((r) => (r.ok ? r.text() : null))
          .catch(() => null)
          .then((t) => (t == null ? viaExtension(url, "text") : t)),
      );
    return sourceCache.get(url);
  };
  // Does the text still describe the sheet's rules? (@import rules aren't counted: a
  // constructed sheet ignores them.)
  function matchesCount(text, count) {
    try {
      const probe = new CSSStyleSheet();
      probe.replaceSync(text);
      return probe.cssRules.length === count;
    } catch {
      return false;
    }
  }
  // A stylesheet as it is at the moment of the snap: everything read from the live
  // page, so the slow part (fetching source text, see sheetCss) can run afterwards
  // while the page carries on changing.
  function freezeSheet(sheet, docBase) {
    let rules;
    try {
      rules = sheet.cssRules;
    } catch {
      return { cross: true, href: sheet.href }; // cross-origin: its text is fetched later, or it's linked
    }
    const base = sheet.href || docBase;
    const node = sheet.ownerNode;
    const cssomLinks = [];
    return {
      href: sheet.href,
      base,
      styleText: node && node.localName === "style" ? node.textContent : null,
      count: [...rules].filter((r) => r.type !== 3).length,
      // The CSSOM's view, for when the source text no longer matches (CSS-in-JS).
      cssom: sheetText(sheet, cssomLinks, docBase),
      cssomLinks,
      imports: [...rules]
        .filter((r) => r.type === 3) // @import
        .map((r) => ({ href: abs(r.href, base), media: r.media && r.media.mediaText, sheet: r.styleSheet ? freezeSheet(r.styleSheet, base) : null })),
    };
  }
  async function sheetCss(f, links) {
    if (f.cross) {
      // Cross-origin: linked instead, unless the extension can fetch its text.
      if (!EXT || !f.href) return null;
      const text = await viaExtension(f.href, "text");
      if (text == null) return null;
      const IMPORT_RE = /@import\s+(?:url\(\s*)?["']?([^"')\s;]+)["']?\s*\)?([^;]*);/gi;
      for (const [, href, media] of text.matchAll(IMPORT_RE)) links.push({ href: abs(href, f.href), media: media.trim() || undefined });
      return text.replace(IMPORT_RE, "").replace(URL_RE, (m, q, u) => (u.startsWith("data:") || u.startsWith("#") ? m : `url("${abs(u, f.href)}")`));
    }
    const text = f.styleText != null ? f.styleText : f.href ? await fetchText(f.href) : null; // constructed sheets have no text
    if (text == null || !matchesCount(text, f.count)) {
      links.push(...f.cssomLinks);
      return f.cssom;
    }
    // Imports first (each from its own source too), then this sheet's text with its
    // relative url()s made absolute against the sheet.
    let out = "";
    for (const im of f.imports) {
      const inner = im.sheet && (await sheetCss(im.sheet, links));
      if (inner == null) links.push({ href: im.href, media: im.media });
      else out += im.media ? `@media ${im.media} {\n${inner}\n}\n` : inner + "\n";
    }
    const own = text.replace(/@import\s[^;]*;/gi, "").replace(URL_RE, (m, q, u) => (u.startsWith("data:") || u.startsWith("#") ? m : `url("${abs(u, f.base)}")`));
    return out + own;
  }

  // Make :hover / :focus rules also apply to the elements marked in the copy:
  //   a:hover  ->  a:is(:hover,.__relay-hover)
  // Specificity is unchanged (a class weighs the same as a pseudo-class). Media queries
  // like (hover:hover) and (any-hover:hover) are left alone.
  const markStates = (css) =>
    css
      .replace(/(?<!(?:^|[^\w-])(?:any-)?hover\s*):hover(?![\w-])/g, ":is(:hover,.__relay-hover)")
      .replace(/:focus-visible(?![\w-])/g, ":is(:focus-visible,.__relay-focus-visible)")
      .replace(/:focus-within(?![\w-])/g, ":is(:focus-within,.__relay-focus-within)")
      .replace(/:focus(?![\w-])/g, ":is(:focus,.__relay-focus)");

  // Captures `d` (the page, or recursively a same-origin iframe's document) in two
  // parts. freeze() reads everything from the live page, at once, so the snapshot is
  // the page at the moment you snapped; finish() does the slow part afterwards
  // (fetching stylesheets, inlining images and fonts) from what freeze() kept, so you
  // can carry on, and snap again, while it runs.
  // Text typed into forms (names, emails, messages) is kept, unless it's turned off for
  // the site (the extension's welcome page). Passwords and hidden fields never are.
  let keepTyped = true;
  const BUTTON_INPUT = /^(submit|button|reset|image)$/i;
  const capture = (d = document) => finish(freeze(d));
  function freeze(d = document) {
    const pageBase = d.baseURI;
    const live = d.documentElement;
    const clone = live.cloneNode(true);
    const frames = []; // [the frame in the copy, its own frozen page]

    // 1. Copy live state into the clone. Both lists line up because the clone
    //    hasn't been touched yet.
    const liveEls = live.querySelectorAll("*");
    const cloneEls = clone.querySelectorAll("*");
    const replacements = [];

    // Hover and focus aren't in the HTML: they're live states of whatever is under the
    // mouse or has focus. Mark those elements in the copy (the copied CSS is rewritten to
    // match the marks, see markStates), so a hovered link stays underlined. Snap with
    // ⌥⇧S while hovering: clicking Snap moves the mouse onto the toolbar.
    const states = [
      [":hover", "__relay-hover"],
      [":focus", "__relay-focus"],
      [":focus-visible", "__relay-focus-visible"],
      [":focus-within", "__relay-focus-within"],
    ];
    const indexOf = new Map([...liveEls].map((el, i) => [el, i]));
    for (const [state, mark] of states) {
      let hit;
      try {
        hit = d.querySelectorAll(state);
      } catch {
        continue; // a browser without that pseudo-class
      }
      for (const el of hit) {
        if (el.id === HOST_ID || el.closest?.(`#${HOST_ID}`)) continue;
        const i = indexOf.get(el);
        if (i !== undefined) cloneEls[i]?.classList.add(mark);
      }
    }
    for (let i = 0; i < liveEls.length; i++) {
      const el = liveEls[i];
      const c = cloneEls[i];
      if (!c) continue;
      const tag = el.localName;
      if (tag === "input") {
        if (el.type === "checkbox" || el.type === "radio") c.toggleAttribute("checked", el.checked);
        // Never copied, even if the page's HTML has one: passwords, and hidden fields
        // (often security tokens; nothing you can see).
        else if (el.type === "password" || el.type === "hidden") c.removeAttribute("value");
        else if (BUTTON_INPUT.test(el.type)) {} // its value is its label
        else if (!keepTyped) c.removeAttribute("value"); // shows its placeholder instead
        else if (el.type !== "file") c.setAttribute("value", el.value);
      } else if (tag === "textarea") {
        c.textContent = keepTyped ? el.value : "";
      } else if (tag === "select") {
        [...el.options].forEach((o, j) => c.options[j] && c.options[j].toggleAttribute("selected", o.selected));
      } else if (tag === "canvas") {
        try {
          const img = document.createElement("img");
          for (const a of el.attributes) img.setAttribute(a.name, a.value);
          img.src = el.toDataURL();
          replacements.push([c, img]);
        } catch {} // tainted canvas: leave it blank
      } else if ((tag === "iframe" || tag === "frame") && frameDoc(el)) {
        // Same-origin frame: freeze it too and embed it inline. The canvas restores its scroll.
        frames.push([c, freeze(frameDoc(el))]);
        c.removeAttribute("src");
        c.setAttribute("sandbox", "allow-same-origin");
        c.setAttribute("data-relay-scroll", `${el.contentWindow.scrollX},${el.contentWindow.scrollY}`);
      } else if (tag === "iframe" || tag === "frame" || tag === "embed" || tag === "object") {
        const r = el.getBoundingClientRect();
        const box = document.createElement("div");
        if (el.id) box.id = el.id;
        if (el.className && typeof el.className === "string") box.className = el.className;
        box.setAttribute(
          "style",
          `${el.getAttribute("style") || ""};width:${r.width}px;height:${r.height}px;display:grid;place-items:center;` +
            "background:repeating-linear-gradient(45deg,#0000 0 8px,#8881 8px 16px);border:1px dashed #8886;" +
            "font:12px system-ui;color:#888;box-sizing:border-box",
        );
        box.textContent = `${tag}${el.src ? ` · ${el.src}` : ""}`;
        replacements.push([c, box]);
      } else if (tag === "img") {
        if (el.currentSrc) c.setAttribute("src", el.currentSrc);
        c.removeAttribute("srcset");
        c.removeAttribute("sizes");
        c.removeAttribute("loading");
      }

      // Scrolled containers (a long list, a panel) keep their scroll position.
      if ((el.scrollTop || el.scrollLeft) && tag !== "iframe" && tag !== "frame") {
        c.setAttribute("data-relay-scroll-el", `${el.scrollLeft},${el.scrollTop}`);
      }

      // Open shadow roots → declarative shadow DOM (one level deep).
      if (el.shadowRoot && el.id !== HOST_ID) {
        const tpl = document.createElement("template");
        tpl.setAttribute("shadowrootmode", "open");
        let css = "";
        for (const s of el.shadowRoot.adoptedStyleSheets || []) css += sheetText(s, [], pageBase) || "";
        tpl.innerHTML = (css ? `<style>${css}</style>` : "") + el.shadowRoot.innerHTML;
        c.prepend(tpl);
      }
    }
    for (const [from, to] of replacements) from.replaceWith(to);

    // 2. Strip anything that runs, plus relay itself.
    const strip = (root) => {
      root
        .querySelectorAll(
          `script, noscript, base, #${HOST_ID}, meta[http-equiv="refresh" i], ` +
            'link[rel~="modulepreload"], link[rel~="preload"], link[rel~="prefetch"], link[rel~="manifest"], picture > source',
        )
        .forEach((n) => n.remove());
      root.querySelectorAll("*").forEach((n) => {
        for (const a of [...n.attributes]) {
          if (a.name.startsWith("on") || /^\s*javascript:/i.test(a.value)) n.removeAttribute(a.name);
        }
        if (n.localName === "template") strip(n.content);
      });
    };
    strip(clone);

    // 3. Styles: every <style>/<link> is replaced, in order, by its CSS (in finish()).
    clone.querySelectorAll('style, link[rel~="stylesheet"]').forEach((n) => {
      if (!n.closest("template")) n.remove();
    });
    const sheets = [];
    for (const sheet of [...d.styleSheets, ...(d.adoptedStyleSheets || [])]) {
      if (sheet.disabled) continue;
      const node = sheet.ownerNode;
      if (node && node.closest && node.closest(`#${HOST_ID}`)) continue;
      sheets.push({ f: freezeSheet(sheet, pageBase), media: sheet.media && sheet.media.mediaText });
    }
    const win = d.defaultView || window;
    const dt = d.doctype;
    return {
      clone,
      pageBase,
      frames,
      sheets,
      fonts: usedFonts(d),
      viewport: { innerWidth: win.innerWidth, innerHeight: win.innerHeight }, // what vh units meant
      doctype: dt ? `<!DOCTYPE ${dt.name}${dt.publicId ? ` PUBLIC "${dt.publicId}"` : ""}${dt.systemId ? ` "${dt.systemId}"` : ""}>` : "",
    };
  }

  async function finish({ clone, pageBase, frames, sheets, fonts, viewport, doctype }) {
    const head = clone.querySelector("head") || clone.insertBefore(document.createElement("head"), clone.firstChild);
    await Promise.all(frames.map(async ([c, inner]) => c.setAttribute("srcdoc", await finish(inner))));

    const styleNodes = [];
    for (const { f, media } of sheets) {
      const links = [];
      const text = await sheetCss(f, links);
      for (const l of links) styleNodes.push({ link: l.href, media: l.media });
      if (text == null) {
        if (f.href) styleNodes.push({ link: f.href, media });
      } else {
        styleNodes.push({ css: markStates(freezeViewportUnits(await inlineCssUrls(pruneFonts(text, fonts), pageBase), viewport)), media });
      }
    }
    for (const s of styleNodes) {
      let el;
      if (s.link) {
        el = document.createElement("link");
        el.rel = "stylesheet";
        el.href = s.link;
      } else {
        el = document.createElement("style");
        el.textContent = s.css;
      }
      if (s.media) el.media = s.media;
      head.appendChild(el);
    }

    // 4. Inline images and style="url(...)" so the snapshot survives the dev server stopping.
    await Promise.all([
      ...[...clone.querySelectorAll("img[src], input[type=image][src]")].map(async (img) => {
        img.setAttribute("src", await inlineAsset(abs(img.getAttribute("src"), pageBase)));
      }),
      ...[...clone.querySelectorAll("video[poster]")].map(async (v) => {
        v.setAttribute("poster", await inlineAsset(abs(v.getAttribute("poster"), pageBase)));
      }),
      ...[...clone.querySelectorAll('[style*="url("]')].map(async (n) => {
        n.setAttribute("style", await inlineCssUrls(n.getAttribute("style"), pageBase));
      }),
    ]);

    for (const n of clone.querySelectorAll("[style]")) {
      const v = n.getAttribute("style");
      if (/v(h|min|max)\b/i.test(v)) n.setAttribute("style", freezeViewportUnits(v, viewport));
    }

    // 5. Anything left relative resolves against the original page.
    const base = document.createElement("base");
    base.href = pageBase;
    head.prepend(base);
    if (!head.querySelector("meta[charset]")) {
      const meta = document.createElement("meta");
      meta.setAttribute("charset", "utf-8");
      head.prepend(meta);
    }
    return doctype + "\n" + clone.outerHTML;
  }

  // ---------------------------------------------------------------- toolbar

  const host = document.createElement("div");
  host.id = HOST_ID;
  host.style.cssText = "all:initial;position:fixed;left:0;top:0;z-index:2147483647";
  // The extension asks an existing toolbar if it still works before showing it again
  // (apps/extension/src/background.js); one left behind by a reload steps aside so a
  // fresh one takes its place.
  if (EXT) host.addEventListener("relay:ping", () => !extAlive() && host.remove());
  const root = host.attachShadow({ mode: "open" });
  // Figma-flavoured: a dark floating pill, the relay mark, a borderless name field,
  // Figma's blue for the primary action, and an icon button for the canvas.
  root.innerHTML = `
    <style>
      :host { --bg: #2c2c2c; --fg: #ffffff; --muted: #ffffff80; --hover: #ffffff14; --blue: #0d99ff; }
      * { box-sizing: border-box; margin: 0; font: 500 12px/1 "Inter", ui-sans-serif, system-ui, -apple-system, sans-serif; letter-spacing: -0.005em; }
      /* Figma UI3's dark tool bar: 40px controls with 8px corners, hairline dividers,
         recessed fields, Figma blue for the main action. */
      .bar { display: flex; align-items: center; gap: 4px; padding: 6px; background: var(--bg); color: var(--fg);
        border-radius: 14px; box-shadow: 0 0 0 0.5px #00000080, inset 0 0 0 0.5px #ffffff14, 0 2px 6px #00000026, 0 10px 28px #00000040; }
      button, a { height: 38px; border: 0; border-radius: 8px; background: transparent; color: var(--fg); cursor: pointer;
        display: inline-flex; align-items: center; justify-content: center; gap: 6px; text-decoration: none; white-space: nowrap;
        transition: background 140ms; }
      button:hover, a:hover { background: var(--hover); }
      /* Lucide icons, drawn finer than their default 2px stroke. */
      svg { width: 18px; height: 18px; flex: none; stroke-width: 1.5; }
      .grip { width: 28px; height: 38px; margin-left: 3px; display: inline-flex; align-items: center; justify-content: center; color: var(--muted);
        border-radius: 6px; cursor: grab; touch-action: none; transition: color 140ms, background 140ms; }
      .grip:hover { color: var(--fg); background: #ffffff0d; }
      .grip svg { width: 16px; height: 16px; }
      :host(.dragging) .grip { cursor: grabbing; }
      input { height: 38px; width: 148px; padding: 0 10px; margin: 0 2px; border: 0; border-radius: 8px; outline: none;
        background: #383838; color: var(--fg); font-size: 12px; transition: background 140ms, box-shadow 140ms; }
      input:hover { background: #3e3e3e; }
      input:focus { background: #383838; box-shadow: inset 0 0 0 1px var(--blue); }
      input::placeholder { color: var(--muted); }
      /* The reset above uses line-height 1, which draws an empty field's caret shorter
         than a filled one's. Text fields get a normal line box. */
      input, .sizer { line-height: 16px; }
      .snap { background: var(--blue); }
      .snap:hover { background: #0b88e2; }
      /* Snaps still uploading: a count on the button's corner, ringed by a spinner. */
      .snap { position: relative; }
      .snap .pending { position: absolute; top: -5px; right: -5px; min-width: 18px; height: 18px; padding: 0 4px; border-radius: 9px;
        background: #fff; color: var(--blue); font-size: 10px; font-weight: 600; line-height: 18px; text-align: center; box-shadow: 0 0 0 2px var(--bg); }
      .snap .pending::after { content: ""; position: absolute; inset: -2px; border-radius: inherit; border: 2px solid transparent; border-top-color: var(--blue);
        animation: relay-spin 800ms linear infinite; }
      .snap .pending[hidden] { display: none; }
      .snap .done-mark { display: none; stroke-width: 2; }
      .snap.done svg { display: none; }
      /* Snapped: a checkmark for a moment, then the camera again. */
      .snap.done .done-mark { display: block; animation: relay-pop 220ms cubic-bezier(0.2, 0, 0, 1); }
      @keyframes relay-pop { from { transform: scale(0.6); opacity: 0; } }
      @keyframes relay-spin { to { transform: rotate(360deg); } }
      @media (prefers-reduced-motion: reduce) { .snap .pending::after { animation-duration: 1600ms; } }
      /* Screen sizes: a recessed segmented group, like Figma's. */
      .devices { display: inline-flex; gap: 2px; padding: 2px; border-radius: 8px; background: #383838; }
      .device { width: 34px; height: 34px; border-radius: 6px; color: var(--muted); }
      .device svg { width: 16px; height: 16px; }
      .device:hover { color: var(--fg); background: #ffffff0f; }
      .device[aria-pressed="true"] { color: var(--fg); background: #ffffff24; }
      /* The bar and its popups sit above the device stage. */
      .bar { position: relative; z-index: 2; }
      .toast, .tip, .menu { z-index: 3; }
      /* Page picker: a combobox for which canvas page snapshots go to. Type to find a
         page or name a new one; the list ends with an Add option. Never empty. */
      .page { height: 38px; max-width: 168px; display: inline-flex; align-items: center; gap: 6px; padding: 0 2px 0 10px;
        border-radius: 8px; background: #383838; color: var(--fg); overflow: hidden; cursor: text; transition: background 140ms, box-shadow 140ms; }
      .page:hover { background: #3e3e3e; }
      .page:focus-within { background: #383838; box-shadow: inset 0 0 0 1px var(--blue); }
      .page.editing { width: 220px; max-width: 220px; } /* while typing a page name */
      .page.editing .combo { flex: 1 1 auto; }
      .page > svg { width: 14px; height: 14px; color: var(--muted); }
      /* Until the toolbar knows where snaps go (connection, pages), a shimmering bar
         stands in for the label rather than flashing "Page 1" or "Connect to relay";
         then the label fades and rises into place as the bar fades out. */
      .page { position: relative; }
      .page .combo, .page .chev-btn { transition: opacity 220ms ease-out, transform 260ms cubic-bezier(0.2, 0, 0, 1); }
      .page.loading .combo, .page.loading .chev-btn { opacity: 0; transform: translateY(3px); }
      .page .skeleton { position: absolute; left: 30px; top: 50%; width: 52px; height: 8px; margin-top: -4px; border-radius: 4px; pointer-events: none;
        background: linear-gradient(90deg, #ffffff12 0%, #ffffff12 35%, #ffffff33 50%, #ffffff12 65%, #ffffff12 100%) 0 0 / 300% 100%;
        opacity: 0; transition: opacity 180ms ease-out; animation: relay-shimmer 1.3s linear infinite; }
      .page.loading .skeleton { opacity: 1; }
      .page:not(.loading) .skeleton { animation: none; }
      @keyframes relay-shimmer { from { background-position: 100% 0; } to { background-position: 0 0; } }
      @media (prefers-reduced-motion: reduce) {
        .page .skeleton { animation: none; }
        .page .combo, .page .chev-btn { transition: opacity 220ms ease-out; transform: none; }
      }
      /* The field sizes to its text: an invisible copy sets the width. */
      .combo { position: relative; min-width: 0; flex: 0 1 auto; display: block; }
      .sizer { display: block; visibility: hidden; overflow: hidden; padding-right: 2px; font-size: 12px; font-weight: 500; white-space: pre; }
      /* Laid over the copy, so the input's own default width doesn't count. */
      /* No rounded corners: at 16px tall they'd turn the left edge into a half-circle that
         clips the caret when the field is empty. */
      input.page-input { position: absolute; inset: 0; width: 100%; height: auto; margin: 0; padding: 0; border-radius: 0; background: transparent; box-shadow: none;
        font-size: 12px; font-weight: 500; text-overflow: ellipsis; }
      input.page-input:hover, input.page-input:focus { background: transparent; box-shadow: none; }
      .chev-btn { width: 24px; height: 30px; flex: none; color: var(--muted); border-radius: 6px; }
      .chev-btn:hover { color: var(--fg); background: #ffffff0f; }
      .chev-btn svg { width: 12px; height: 12px; transition: transform 160ms ease; }
      .page.open .chev-btn svg { transform: rotate(180deg); }
      .menu { position: absolute; bottom: calc(100% + 8px); min-width: 180px; max-width: 260px; max-height: 280px; overflow-y: auto;
        padding: 4px; border-radius: 10px; background: #1e1e1e; color: var(--fg); box-shadow: 0 0 0 0.5px #ffffff1f inset, 0 0 0 0.5px #00000080, 0 8px 24px #00000059;
        opacity: 0; transform: translateY(4px) scale(0.98); transform-origin: 50% 100%; pointer-events: none;
        transition: opacity 140ms ease, transform 160ms cubic-bezier(0.2, 0, 0, 1); }
      .menu.open { opacity: 1; transform: none; pointer-events: auto; }
      :host([data-corner^="top"]) .menu { bottom: auto; top: calc(100% + 8px); transform-origin: 50% 0; transform: translateY(-4px) scale(0.98); }
      :host([data-corner^="top"]) .menu.open { transform: none; }
      .option { height: 30px; display: flex; align-items: center; gap: 8px; padding: 0 8px; border-radius: 6px; font-weight: 400; cursor: default; }
      .option svg { width: 14px; height: 14px; flex: none; }
      .option[aria-selected="true"] { background: var(--blue); }
      .option .tick { visibility: hidden; }
      .option.current .tick { visibility: visible; }
      .option.add { color: var(--fg); }
      .option.disabled { color: var(--muted); }
      .option.add .name b { font-weight: 500; }
      .menu hr { height: 1px; margin: 0 -4px 4px; border: 0; background: #ffffff1a; }
      /* A pinned footer; the pages scroll above it (scroll-padding keeps the highlighted
         page clear of it when arrowing through). */
      .menu { scroll-padding: 4px 0 42px; }
      .menu-foot { position: sticky; bottom: -4px; z-index: 1; margin: 4px -4px -4px; padding: 0 4px 4px; background: #1e1e1e; }
      .menu-empty { padding: 6px 8px 4px; color: var(--muted); font-size: 12px; font-weight: 400; }
      .menu .name { flex: 1; min-width: 0; text-align: left; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      /* Tablet/mobile: the page shown at that size in a device frame on a plain backdrop. */
      .stage { position: fixed; inset: 0; z-index: 1; display: grid; place-content: center; justify-items: center; gap: 14px;
        background: #ececec; overscroll-behavior: contain; }
      .stage[hidden] { display: none; }
      /* A quiet frame: hairline edge and a soft shadow rather than a device bezel. */
      .device-frame { position: relative; box-sizing: content-box; background: #fff; overflow: hidden; transform-origin: 50% 50%;
        box-shadow: 0 0 0 1px #0000001a, 0 1px 2px #0000000f, 0 12px 32px #0000001a; }
      .device-frame iframe { display: block; border: 0; width: 100%; height: 100%; background: #fff; }
      .device-label { font-size: 12px; font-weight: 500; color: #6b6b6b; font-variant-numeric: tabular-nums; }
      /* Tooltips: shown after a short hover, on the side facing the middle of the screen. */
      .tip { position: absolute; bottom: calc(100% + 10px); left: 0; padding: 6px 9px; border-radius: 6px; white-space: nowrap;
        background: #1e1e1e; color: #ffffffeb; font-size: 11px; font-weight: 400; line-height: 1.2; letter-spacing: 0.01em;
        box-shadow: 0 4px 12px #00000040;
        opacity: 0; transform: translate(-50%, 2px); transition: opacity 120ms, transform 120ms; pointer-events: none; }
      .tip.show { opacity: 1; transform: translate(-50%, 0); }
      .tip::after { content: ""; position: absolute; left: var(--tail, 50%); top: calc(100% - 1px); width: 10px; height: 6px; transform: translateX(-50%);
        background: #1e1e1e; clip-path: polygon(0 0, 100% 0, 50% 100%); }
      .tip kbd { margin-left: 8px; font: inherit; color: #ffffff73; }
      /* Docked in a top corner: tooltip below the bar, tail pointing up. */
      :host([data-corner^="top"]) .tip { bottom: auto; top: calc(100% + 10px); transform: translate(-50%, -2px); }
      :host([data-corner^="top"]) .tip.show { transform: translate(-50%, 0); }
      :host([data-corner^="top"]) .tip::after { top: auto; bottom: calc(100% - 1px); clip-path: polygon(50% 0, 100% 100%, 0 100%); }
      .icon { width: 38px; }
      .canvas-link { background: #383838; }
      .canvas-link:hover { background: #444444; }
      button:disabled { opacity: .6; cursor: progress; }
      /* Groups are set apart by space alone (12px with the bar's gaps), no rules. */
      .sep { flex: none; width: 4px; }
      /* The toast sits on the side of the bar facing the middle of the screen. */
      :host([data-corner^="top"]) .toast { bottom: auto; top: calc(100% + 8px); transform: translateY(-4px); }
      :host([data-corner^="top"]) .toast.show { transform: none; }
      :host([data-corner$="left"]) .toast { right: auto; left: 0; }
      .toast { position: absolute; right: 0; bottom: calc(100% + 8px); padding: 8px 10px; border-radius: 8px;
        background: var(--bg); color: var(--fg); box-shadow: 0 0 0 0.5px #ffffff1f inset, 0 4px 14px #00000040; white-space: nowrap;
        opacity: 0; transform: translateY(4px); transition: opacity 250ms, transform 250ms; pointer-events: none; }
      .toast.show { opacity: 1; transform: none; }
      .toast.err { color: #ffb4b4; }
      /* First snap on a site, in the extension: where the snaps go, who sees them, and
         whether typed text comes along. On the side of the bar facing the screen's middle. */
      .ask { position: absolute; right: 0; bottom: calc(100% + 8px); z-index: 4; width: 300px; padding: 14px; border-radius: 12px;
        background: var(--bg); color: var(--fg); box-shadow: 0 0 0 0.5px #ffffff1f inset, 0 8px 28px #00000059; font-size: 12px; line-height: 1.45; }
      .ask[hidden] { display: none; }
      :host([data-corner^="top"]) .ask { bottom: auto; top: calc(100% + 8px); }
      :host([data-corner$="left"]) .ask { right: auto; left: 0; }
      .ask h2 { margin: 0 0 6px; font-size: 13px; font-weight: 600; line-height: 1.35; }
      .ask p { margin: 0 0 12px; color: var(--muted); }
      .ask .actions { display: flex; justify-content: flex-end; gap: 6px; }
      .ask .actions button { height: 30px; padding: 0 12px; font-size: 12px; font-weight: 500; }
      .ask .cancel { background: #383838; }
      .ask .cancel:hover { background: #444444; }
      .ask .ok { background: var(--blue); }
      .ask .ok:hover { background: #0b88e2; }
      /* Cloud: the project snaps go into, before the page picker. */
      .proj { background: #383838; overflow: hidden; }
      .proj:hover { background: #444444; }
      .proj[hidden] { display: none; }
      /* Cloud mode, not connected: one blue button in place of the page picker and Snap. */
      .connect { padding: 0 14px; background: var(--blue); font-weight: 500; }
      .connect:hover { background: #0b88e2; }
      .connect[hidden], .page[hidden], .snap[hidden], .sep[hidden] { display: none; }
    </style>
    <div class="stage" hidden>
      <div class="device-frame"><iframe name="relay-device" title="Device preview"></iframe></div>
      <div class="device-label"></div>
    </div>
    <div class="toast" part="toast"></div>
    <div class="ask" role="dialog" aria-modal="false" aria-labelledby="relay-ask-title" hidden>
      <h2 id="relay-ask-title"></h2>
      <p>Everyone on the project's team will see these snapshots.</p>
      <div class="actions"><button type="button" class="cancel">Cancel</button><button type="button" class="ok">Snap</button></div>
    </div>
    <div class="tip" role="tooltip"></div>
    <div class="menu" id="relay-pages" role="listbox" aria-label="Canvas pages"></div>
    <div class="bar">
      <span class="grip" aria-label="Move the toolbar" role="button" tabindex="-1">
        <!-- Lucide: grip-vertical -->
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="9" cy="12" r="1" /><circle cx="9" cy="5" r="1" /><circle cx="9" cy="19" r="1" />
          <circle cx="15" cy="12" r="1" /><circle cx="15" cy="5" r="1" /><circle cx="15" cy="19" r="1" />
        </svg>
      </span>
      <span class="sep"></span>
      <button class="icon proj" type="button" hidden aria-label="Switch project" data-tip="Switch project">
        <!-- Lucide: folder -->
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />
        </svg>
      </button>
      <label class="page loading" data-tip="Snap to page">
        <!-- Lucide: file -->
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z" /><path d="M14 2v5a1 1 0 0 0 1 1h5" />
        </svg>
        <span class="skeleton" aria-hidden="true"></span>
        <span class="combo"><span class="sizer" aria-hidden="true">Page 1</span><input class="page-input" value="Page 1" role="combobox"
          aria-label="Canvas page for snapshots" aria-autocomplete="list" aria-expanded="false" aria-controls="relay-pages" spellcheck="false" autocomplete="off" /></span>
        <button class="chev-btn" type="button" tabindex="-1" aria-label="Show pages">
          <!-- Lucide: chevron-down -->
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
        </button>
      </label>
      <button class="connect" type="button" hidden>Connect to relay</button>
      <span class="sep snap-sep"></span>
      <button class="icon snap" aria-label="Snap this page state" data-tip="Snap" data-key="⌥⇧S">
        <!-- Lucide: camera -->
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M13.997 4a2 2 0 0 1 1.76 1.05l.486.9A2 2 0 0 0 18.003 7H20a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h1.997a2 2 0 0 0 1.759-1.048l.489-.904A2 2 0 0 1 10.004 4z" />
          <circle cx="12" cy="13" r="3" />
        </svg>
        <span class="pending" aria-hidden="true" hidden></span>
        <!-- Lucide: check -->
        <svg class="done-mark" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M20 6 9 17l-5-5" />
        </svg>
      </button>
      <span class="sep"></span>
      <span class="devices" role="group" aria-label="Screen size">
        <button class="device" data-device="desktop" aria-label="Desktop" data-tip="Desktop">
          <!-- Lucide: monitor -->
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect width="20" height="14" x="2" y="3" rx="2" /><line x1="8" x2="16" y1="21" y2="21" /><line x1="12" x2="12" y1="17" y2="21" />
          </svg>
        </button>
        <button class="device" data-device="tablet" aria-label="Tablet" data-tip="Tablet" data-key="768 × 1024">
          <!-- Lucide: tablet -->
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect width="16" height="20" x="4" y="2" rx="2" ry="2" /><line x1="12" x2="12.01" y1="18" y2="18" />
          </svg>
        </button>
        <button class="device" data-device="mobile" aria-label="Mobile" data-tip="Mobile" data-key="390 × 664">
          <!-- Lucide: smartphone -->
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect width="14" height="20" x="5" y="2" rx="2" ry="2" /><path d="M12 18h.01" />
          </svg>
        </button>
      </span>
      <span class="sep"></span>
      <a class="icon canvas-link" href="${SERVER}/" target="${CANVAS_TAB}" aria-label="Open the canvas" data-tip="Open canvas">
        <!-- Lucide: square-arrow-out-up-right -->
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M21 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h6" />
          <path d="m21 3-9 9" />
          <path d="M15 3h6v6" />
        </svg>
      </a>
    </div>`;

  const $ = (s) => root.querySelector(s);
  const bar = $(".bar");
  const snapBtn = $(".snap");
  const toast = $(".toast");

  const store = {
    get: (k) => {
      try {
        return localStorage.getItem(k);
      } catch {
        return null;
      }
    },
    set: (k, v) => {
      try {
        localStorage.setItem(k, v);
      } catch {}
    },
  };

  // ---------------------------------------------------------------- relay cloud
  // In cloud mode the toolbar is connected to one project by a capture token: made in
  // a popup on relay cloud (where you sign in and pick the project), sent back here
  // with postMessage, and kept for this site. It lasts 12 hours and only works from
  // this site.
  const CONN_KEY = `relay:cloud:${SERVER}`;
  let conn = null; // { token, expiresAt, project: { id, name } }
  const live = (c) => !!(c && c.token && c.project && Date.parse(c.expiresAt) > Date.now());
  if (CLOUD && !EXT) {
    try {
      conn = JSON.parse(store.get(CONN_KEY));
    } catch {}
    if (!live(conn)) conn = null;
  }
  // The extension keeps the connection itself (not in the site's storage, where the
  // site could read it), for every site.
  let connChecked = !EXT; // the extension answers a moment after the toolbar appears
  if (EXT)
    chrome.runtime
      .sendMessage({ type: "connection" })
      .then((c) => {
        if (live(c)) conn = c;
      })
      .catch(() => {})
      .finally(() => {
        connChecked = true;
        loadPages();
      });
  const setConn = (c) => {
    conn = c;
    if (EXT) !c && chrome.runtime.sendMessage({ type: "disconnect" }).catch(() => {});
    else store.set(CONN_KEY, c ? JSON.stringify(c) : "");
  };
  const connected = () => {
    if (conn && !live(conn)) setConn(null);
    return !!conn;
  };

  let connecting = null;
  function connect() {
    if (connecting) return connecting;
    connecting = (EXT ? connectExtension() : connectPopup())
      .then((c) => {
        if (EXT) conn = c;
        else setConn(c);
        loadPages();
        return c;
      })
      .finally(() => (connecting = null));
    return connecting;
  }
  // The extension opens the Connect window and waits for relay cloud to hand it the token.
  async function connectExtension() {
    const r = await chrome.runtime.sendMessage({ type: "connect", project: conn?.project.id || null });
    if (!live(r && r.connection)) throw new Error((r && r.error) || "Not connected");
    return r.connection;
  }
  function connectPopup() {
    const q = new URLSearchParams({ origin: location.origin });
    const hint = conn?.project.id || PROJECT_HINT;
    if (hint) q.set("project", hint);
    const w = 460;
    const h = 620;
    const features = `popup,width=${w},height=${h},left=${Math.round(screenX + (outerWidth - w) / 2)},top=${Math.round(screenY + (outerHeight - h) / 3)}`;
    const win = window.open(`${SERVER}/capture/connect?${q}`, "relay-connect", features);
    if (!win) return Promise.reject(new Error("Allow pop-ups for this site to connect relay"));
    return new Promise((resolve, reject) => {
      const done = (fn, v) => {
        removeEventListener("message", onMessage);
        clearInterval(poll);
        fn(v);
      };
      // Only messages from that popup, on relay cloud.
      const onMessage = (e) => {
        if (e.origin !== SERVER || e.source !== win) return;
        if (e.data?.type === "relay:connected" && live(e.data.connection)) done(resolve, e.data.connection);
        else if (e.data?.type === "relay:cancelled") done(reject, new Error("Not connected"));
      };
      addEventListener("message", onMessage);
      const poll = setInterval(() => win.closed && done(reject, new Error("Not connected")), 500);
    });
  }

  async function cloudApi(path, init = {}) {
    if (!connected()) throw new Error("Not connected");
    // The extension calls from its background worker (no CORS, and the site never sees the token).
    const res = EXT
      ? await chrome.runtime.sendMessage({ type: "api", path, method: init.method || "GET", body: init.body })
      : await fetch(`${SERVER}/api/capture${path}`, {
          ...init,
          headers: { authorization: `Bearer ${conn.token}`, ...(init.body ? { "content-type": "application/json" } : {}) },
        });
    const body = EXT ? res.body || {} : await res.json().catch(() => ({}));
    if (res.status === 401) {
      setConn(null); // expired or revoked: the next snap reconnects
      showPage();
    }
    if (!res.ok) throw new Error(body.error || res.statusText);
    return body;
  }

  // Hash, upload straight to storage (a signed URL), then add it to the project. Its
  // picture is taken in the cloud.
  async function cloudSnap(html, meta) {
    if (EXT) {
      const { page, label, ...rest } = meta;
      const r = await chrome.runtime.sendMessage({ type: "snap", html, meta: rest, label, page });
      if (r.status === 401) {
        conn = null;
        showPage();
      }
      if (!r.ok) throw new Error(r.error || "upload failed");
      return r.body;
    }
    if (!crypto.subtle) throw new Error("snapping to relay cloud needs an https or localhost page");
    const bytes = new TextEncoder().encode(html);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    const sha = Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
    const { uploads } = await cloudApi("/prepare", { method: "POST", body: JSON.stringify({ html_sha: sha }) });
    if (uploads.html) {
      const res = await fetch(uploads.html.signedUrl, { method: "PUT", headers: { "content-type": "text/html; charset=utf-8" }, body: bytes });
      if (!res.ok) throw new Error(`upload failed (${res.status})`);
    }
    const { page, label, ...rest } = meta;
    return cloudApi("/snapshots", { method: "POST", body: JSON.stringify({ meta: rest, label, page, html_sha: sha }) });
  }
  const canvasUrl = () => (!CLOUD ? `${SERVER}/` : conn ? `${SERVER}/p/${conn.project.id}` : `${SERVER}/projects`);
  // Drag the grip anywhere; on release the toolbar snaps to the nearest corner,
  // which is remembered for this site.
  const MARGIN = 16;
  const CORNERS = ["top-left", "top-right", "bottom-left", "bottom-right"];
  const place = (corner, animate) => {
    const { width, height } = host.getBoundingClientRect();
    const left = corner.endsWith("left") ? MARGIN : innerWidth - width - MARGIN;
    const top = corner.startsWith("top") ? MARGIN : innerHeight - height - MARGIN;
    host.style.transition = animate ? "left 280ms cubic-bezier(.2,.8,.2,1), top 280ms cubic-bezier(.2,.8,.2,1)" : "none";
    host.style.left = `${left}px`;
    host.style.top = `${top}px`;
    host.dataset.corner = corner;
  };
  let corner = CORNERS.includes(store.get("relay:corner")) ? store.get("relay:corner") : "bottom-right";
  addEventListener("resize", () => place(corner, false));
  // The bar changes width after it's placed (the page picker fills in its page name),
  // so keep it anchored to its corner whenever its size changes.
  new ResizeObserver(() => {
    if (host.isConnected && !host.classList.contains("dragging")) place(corner, false);
  }).observe(host);

  const grip = $(".grip");
  grip.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const start = host.getBoundingClientRect();
    const dx = e.clientX - start.left;
    const dy = e.clientY - start.top;
    host.classList.add("dragging");
    host.style.transition = "none";

    // While dragging, a full-screen layer inside the toolbar catches every move and
    // release, even over iframes or other things that would otherwise swallow them.
    const shield = document.createElement("div");
    shield.style.cssText = "position:fixed;inset:0;z-index:2147483647;cursor:grabbing;background:transparent";
    root.appendChild(shield);

    // Recent pointer positions, to measure the throw's velocity on release.
    const trail = [{ x: e.clientX, y: e.clientY, t: e.timeStamp }];
    trail.start = { x: e.clientX, y: e.clientY };
    const last = () => trail[trail.length - 1];

    const move = (ev) => {
      if (ev.pointerType === "mouse" && !(ev.buttons & 1)) return finish(ev); // the release was missed
      host.style.left = `${ev.clientX - dx}px`;
      host.style.top = `${ev.clientY - dy}px`;
      trail.push({ x: ev.clientX, y: ev.clientY, t: ev.timeStamp });
      while (trail.length > 2 && ev.timeStamp - trail[0].t > 100) trail.shift();
    };

    let done = false;
    const finish = (ev) => {
      if (done) return; // several signals can end a drag; only the first counts
      done = true;
      removeEventListener("pointermove", move, true);
      removeEventListener("pointerup", finish, true);
      removeEventListener("pointercancel", finish, true);
      removeEventListener("blur", finish);
      shield.remove();
      host.classList.remove("dragging");

      // Carry the throw: project where the release velocity would take the grip
      // (like flicking a picture-in-picture window), then take the nearest corner.
      const end = ev && "clientX" in ev ? { x: ev.clientX, y: ev.clientY, t: ev.timeStamp } : last();
      const first = trail[0];
      const dt = Math.max(end.t - first.t, 1);
      const recent = end.t - last().t < 80; // held still before letting go = no throw
      const vx = recent ? (end.x - first.x) / dt : 0; // px per ms
      const vy = recent ? (end.y - first.y) / dt : 0;
      const THROW = 300; // ms of momentum
      const px = end.x + vx * THROW;
      const py = end.y + vy * THROW;
      // A direction you barely moved in keeps its current side (a straight flick up
      // from bottom-right lands top-right, not wherever the grip happens to be).
      const MOVED = 48;
      const [vSide, hSide] = corner.split("-");
      const v = Math.abs(py - trail.start.y) < MOVED ? vSide : py < innerHeight / 2 ? "top" : "bottom";
      const h = Math.abs(px - trail.start.x) < MOVED ? hSide : px < innerWidth / 2 ? "left" : "right";
      corner = `${v}-${h}`;
      store.set("relay:corner", corner);
      place(corner, true);
    };

    // Listen on the whole window, in the capture phase, so a release anywhere ends it.
    addEventListener("pointermove", move, true);
    addEventListener("pointerup", finish, true);
    addEventListener("pointercancel", finish, true);
    addEventListener("blur", finish); // switched windows mid-drag
  });

  let toastTimer;
  const say = (msg, err = false) => {
    toast.textContent = msg;
    toast.classList.toggle("err", err);
    toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove("show"), 2200);
  };

  // The first snap from a site, in the extension. Resolves to null (cancelled) or
  // { keepTyped }.
  const askBox = $(".ask");
  function askSite(projectName) {
    return new Promise((resolve) => {
      $("#relay-ask-title").textContent = `Snap ${location.host ? `pages from ${location.host}` : "local files"} into “${projectName}”?`;
      askBox.hidden = false;
      const ok = $(".ask .ok");
      ok.focus();
      const done = (v) => {
        askBox.hidden = true;
        askBox.removeEventListener("click", onClick);
        askBox.removeEventListener("keydown", onKey);
        resolve(v);
      };
      const onClick = (e) => {
        if (e.target.closest(".ok")) done({ keepTyped: true });
        else if (e.target.closest(".cancel")) done(null);
      };
      const onKey = (e) => {
        e.stopPropagation(); // the page's shortcuts stay out of it
        if (e.key === "Escape") done(null);
      };
      askBox.addEventListener("click", onClick);
      askBox.addEventListener("keydown", onKey);
    });
  }

  // Tells relay cloud a snap failed, so sites it can't capture get fixed: where it
  // failed, the error, this site's host and the size. Never the page or its address.
  // Only while connected (it goes with the capture token); never in the way.
  function reportFailure(stage, message, bytes) {
    if (!connected() || /Update the relay extension|Reconnect relay/.test(message)) return;
    const body = JSON.stringify({ stage, message: message.slice(0, 500), host: location.host || location.protocol, bytes });
    (EXT ? chrome.runtime.sendMessage({ type: "api", path: "/failures", method: "POST", body }) : cloudApi("/failures", { method: "POST", body })).catch(() => {});
  }

  // Snapping only takes the moment it needs to freeze the page (freeze()). The rest,
  // finishing the copy and uploading it, waits here and runs one snap at a time, oldest
  // first, while you carry on and snap again. The snap button counts what's still going.
  const queue = [];
  let working = false;
  let starting = false; // between the click and the freeze (connecting, asking about the site)
  async function snap() {
    if (starting || !host.isConnected || !askBox.hidden) return; // not a toolbar that stepped aside (below), nor while asking
    // The extension was reloaded or updated since this toolbar was shown: it can't
    // reach the extension any more, and every click would quietly do nothing.
    if (EXT && !extAlive()) return say("relay was updated. Reload this page to keep snapping.", true);
    starting = true;
    try {
      // Not connected yet: the popup has to open now, while this is still the click.
      if (CLOUD && !connected()) {
        try {
          await connect();
        } catch (e) {
          if (e.message !== "Not connected") say(e.message, true);
          return;
        }
      }
      if (EXT) {
        try {
          const site = await chrome.runtime.sendMessage({ type: "site", origin: location.origin });
          if (site.allowed) keepTyped = !!site.keepTyped;
          else {
            const answer = await askSite(conn.project.name);
            if (!answer) return say("Not snapped", true);
            keepTyped = answer.keepTyped;
            await chrome.runtime.sendMessage({ type: "site", origin: location.origin, allow: true, keepTyped });
          }
        } catch (e) {
          return say(extAlive() ? `Snapshot failed: ${e.message || e}` : "relay was updated. Reload this page to keep snapping.", true);
        }
      }
      // In tablet/mobile mode, capture the page inside the device frame at that size.
      const doc = deviceDoc() || document;
      const win = doc.defaultView;
      let frozen;
      try {
        frozen = freeze(doc);
      } catch (e) {
        return failed(e, "capture", null);
      }
      queue.push({
        frozen,
        meta: {
          url: win.location.href,
          title: doc.title,
          viewport: { w: win.innerWidth, h: win.innerHeight },
          scroll: { x: win.scrollX, y: win.scrollY },
          docHeight: Math.max(doc.documentElement.scrollHeight, doc.body?.scrollHeight || 0),
          page: pageId(),
        },
      });
      showDone();
      showPending();
      work();
    } finally {
      starting = false;
    }
  }

  async function work() {
    if (working) return;
    working = true;
    while (queue.length) {
      const { frozen, meta } = queue[0];
      let stage = "capture";
      let bytes = null;
      try {
        const html = await finish(frozen);
        stage = "upload";
        bytes = html.length;
        if (CLOUD) await cloudSnap(html, meta);
        else {
          const res = await fetch(`${SERVER}/api/snapshots`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ html, meta }),
          });
          if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || res.statusText);
          const saved = await res.json().catch(() => ({}));
          // A folder linked to relay cloud: offline or signed out, the snap waits to upload.
          if (saved.queued) say(`Saved · will upload when relay cloud is reachable`, true);
        }
      } catch (e) {
        failed(e, stage, bytes);
      }
      queue.shift();
      showPending();
    }
    working = false;
  }
  function failed(e, stage, bytes) {
    say(`Snapshot failed: ${e.message || e}`, true);
    console.error("[relay]", e);
    if (CLOUD) reportFailure(stage, String(e.message || e), bytes);
  }
  // How many snaps are still being finished or uploaded, on the snap button.
  function showPending() {
    const n = queue.length;
    const badge = $(".pending");
    badge.hidden = !n;
    badge.textContent = n > 9 ? "9+" : String(n);
    snapBtn.setAttribute("aria-busy", String(!!n));
    snapBtn.dataset.tip = n ? `Snap · ${n} uploading` : "Snap";
  }
  // Leaving the page would lose snaps that haven't gone up yet: the browser asks first.
  addEventListener("beforeunload", (e) => {
    if (!queue.length) return;
    e.preventDefault();
    e.returnValue = "";
  });

  // Done: the snap button shows a checkmark for a moment (no message).
  let doneTimer;
  function showDone() {
    snapBtn.classList.remove("done");
    void snapBtn.offsetWidth; // a snap right after another shows its checkmark again
    snapBtn.classList.add("done");
    snapBtn.setAttribute("aria-label", "Snapped");
    clearTimeout(doneTimer);
    doneTimer = setTimeout(() => {
      snapBtn.classList.remove("done");
      snapBtn.setAttribute("aria-label", "Snap this page state");
    }, 1500);
  }

  snapBtn.addEventListener("click", snap);

  // Screen sizes. Desktop is the page itself; tablet and mobile show it at that size
  // in a device frame (scaled down if the window is too small) and snaps capture that.
  const DEVICES = {
    tablet: { w: 768, h: 1024, radius: 16, name: "Tablet" },
    // An iPhone's visible browser area (Safari's own bars take the rest of the 844pt screen).
    mobile: { w: 390, h: 664, radius: 24, name: "Mobile" },
  };
  const stage = $(".stage");
  const frameBox = $(".device-frame");
  const frame = frameBox.querySelector("iframe");
  let device = DEVICES[store.get("relay:device")] ? store.get("relay:device") : "desktop";
  const deviceDoc = () => {
    if (device === "desktop") return null;
    try {
      const d = frame.contentDocument;
      return d && d.readyState !== "loading" && d.URL !== "about:blank" ? d : null;
    } catch {
      return null;
    }
  };
  const fitDevice = () => {
    const spec = DEVICES[device];
    if (!spec) return;
    const scale = Math.min(1, (innerHeight - 110) / spec.h, (innerWidth - 64) / spec.w);
    frameBox.style.width = `${spec.w}px`;
    frameBox.style.height = `${spec.h}px`;
    frameBox.style.borderRadius = `${spec.radius}px`;
    frameBox.style.transform = `scale(${scale})`;
    frameBox.style.margin = `${(-(1 - scale) * spec.h) / 2}px ${(-(1 - scale) * spec.w) / 2}px`; // let the grid see the scaled size
    $(".device-label").textContent = `${spec.name} · ${spec.w} × ${spec.h}${scale < 1 ? ` · ${Math.round(scale * 100)}%` : ""}`;
  };
  const setDevice = (next) => {
    device = DEVICES[next] ? next : "desktop";
    store.set("relay:device", device);
    for (const b of root.querySelectorAll(".device")) b.setAttribute("aria-pressed", String(b.dataset.device === device));
    if (device === "desktop") {
      stage.hidden = true;
      frame.src = "about:blank";
      return;
    }
    stage.hidden = false;
    if (!frame.src || frame.src === "about:blank") frame.src = location.href;
    fitDevice();
  };
  for (const b of root.querySelectorAll(".device")) b.addEventListener("click", () => setDevice(b.dataset.device));
  addEventListener("resize", fitDevice);
  // Scrolling the backdrop shouldn't scroll the real page underneath.
  stage.addEventListener("wheel", (e) => e.target === stage && e.preventDefault(), { passive: false });

  // ---------------------------------------------------------------- page picker
  //
  // Which canvas page new snapshots land on: a combobox. Type to filter the pages, or
  // to name a new one; the last option adds a page. It always shows a page (a canvas
  // that has never been opened is just "Page 1"), and leaving the field without
  // choosing puts the current page back. Your pick is remembered per relay; until you
  // pick, it follows the page open on the canvas.
  const pageBox = $(".page");
  const pageInput = $(".page-input");
  const sizer = $(".sizer");
  const menu = $(".menu");
  // Remembered per local relay, or per cloud project.
  const pageKey = () => (CLOUD ? `relay:page:${conn?.project.id}` : `relay:page:${new URL(SERVER).port || "80"}`);
  let pages = [{ id: "p1", name: "Page 1" }];
  let canvasPage = "p1";
  let typed = false; // has the field been edited since it opened
  let active = 0; // highlighted option
  let options = []; // [{ page } | { add: typed name, or "" before anything is typed }]
  const currentPage = () => pages.find((p) => p.id === store.get(pageKey())) || pages.find((p) => p.id === canvasPage) || pages[0];
  const pageId = () => currentPage().id;
  const isOpen = () => pageBox.classList.contains("open");
  const setText = (text) => {
    pageInput.value = text;
    sizer.textContent = text || " ";
  };

  // A new name animates the picker's width (and so the whole bar, which stays anchored
  // to its corner) and cross-fades the text, instead of the toolbar jumping in size.
  const RESIZE = { duration: 260, easing: "cubic-bezier(0.2, 0, 0, 1)" };
  // Cloud mode, before connecting: the picker is where you connect.
  const pageLabel = () => (CLOUD && !connected() ? "Connect to relay" : currentPage().name);
  // Cloud mode: which project snaps go to, and a button to pick another one.
  const projBtn = $(".proj");
  projBtn.addEventListener("click", () => {
    hideTip();
    connect().catch((e) => e.message !== "Not connected" && say(e.message, true));
  });
  const connectBtn = $(".connect");
  connectBtn.addEventListener("click", () => connect().catch((e) => e.message !== "Not connected" && say(e.message, true)));
  // Grows a control open from nothing (or closes it to nothing) while it fades, so the
  // bar changes width smoothly instead of jumping. -4px cancels the bar's gap beside it.
  const SLIDE = { duration: 320, easing: "cubic-bezier(0.2, 0, 0, 1)" };
  const smooth = () => host.isConnected && !matchMedia("(prefers-reduced-motion: reduce)").matches;
  function slide(el, open) {
    if (el.dataset.open === String(open)) return; // already there, or on its way
    el.dataset.open = String(open);
    const settled = !el.getAnimations().length;
    if (settled && el.hidden === !open) return; // already showing (or hidden) as wanted
    for (const a of el.getAnimations()) a.cancel();
    if (open) el.hidden = false;
    if (!smooth()) return void (el.hidden = !open);
    const cs = getComputedStyle(el);
    const full = { width: `${el.getBoundingClientRect().width}px`, paddingLeft: cs.paddingLeft, paddingRight: cs.paddingRight, marginRight: cs.marginRight, opacity: 1 };
    const none = { width: "0px", paddingLeft: "0px", paddingRight: "0px", marginRight: "-4px", opacity: 0 };
    el.style.overflow = "hidden";
    el.animate(open ? [none, full] : [full, none], SLIDE).finished.then(
      () => {
        el.style.overflow = "";
        if (!open) el.hidden = true;
      },
      () => {}, // cancelled: the next slide takes over
    );
  }
  const showPage = () => {
    const name = pageLabel();
    const revealing = pageBox.classList.contains("loading");
    pageBox.classList.remove("loading");
    if (CLOUD) {
      // Connected or not: the folder, page picker and Snap, or one Connect button. They
      // trade places in one motion.
      const off = !connected();
      if (!off && pageBox.dataset.open === "false") setText(name); // sized for the real page name as it opens
      slide(connectBtn, off);
      for (const el of [projBtn, pageBox, $(".snap-sep"), snapBtn]) slide(el, !off);
      projBtn.dataset.tip = connected() ? `In ${conn.project.name} · Switch project` : "Switch project";
      projBtn.setAttribute("aria-label", projBtn.dataset.tip);
    }
    pageBox.dataset.tip = !CLOUD ? `Snap to ${name}` : connected() ? `Snap to ${conn.project.name} › ${name}` : "Choose the relay project to snap into";
    if (root.activeElement === pageInput || pageInput.value === name) return; // don't fight typing
    const before = host.isConnected ? pageBox.getBoundingClientRect().width : 0;
    setText(name);
    const after = pageBox.getBoundingClientRect().width;
    if (!before || Math.abs(after - before) < 1 || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    pageBox.animate([{ width: `${before}px` }, { width: `${after}px` }], RESIZE);
    if (!revealing) pageInput.animate([{ opacity: 0, transform: "translateY(2px)" }, { opacity: 1, transform: "none" }], { duration: 200, easing: "ease-out" }); // the reveal has its own fade
  };
  async function loadPages() {
    try {
      if (!connChecked) return; // asked again once the extension answers
      if (CLOUD && !connected()) return void showPage();
      const doc = CLOUD ? await cloudApi("") : await fetch(`${SERVER}/api/canvas`).then((r) => r.json());
      if (CLOUD) setConn({ ...conn, project: doc.project }); // renamed since
      const list = Array.isArray(doc.pages) ? doc.pages.filter((p) => p && p.id).map((p) => ({ id: p.id, name: p.name || "Untitled" })) : [];
      pages = list.length ? list : [{ id: "p1", name: "Page 1" }]; // never empty
      canvasPage = pages.some((p) => p.id === doc.activePage) ? doc.activePage : pages[0].id;
    } catch {} // relay not answering: keep what we have
    showPage();
    if (isOpen()) renderMenu();
  }

  const TICK = '<svg class="tick" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg>';
  const PLUS = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14" /><path d="M12 5v14" /></svg>';
  function renderMenu() {
    const q = typed ? pageInput.value.trim() : "";
    const lower = q.toLowerCase();
    const matches = pages.filter((p) => !lower || p.name.toLowerCase().includes(lower));
    // Any typed name can be added, even one an existing page already has.
    options = [...matches.map((page) => ({ page })), { add: q }];
    if (!typed) active = Math.max(0, matches.findIndex((p) => p.id === pageId()));
    else active = matches.length ? 0 : options.length - 1; // first match, or Add when nothing matches
    if (!matches.length && !options.at(-1).add) active = -1; // nothing to pick
    const els = options.map((o, i) => {
      const el = document.createElement("div");
      el.className = "option";
      el.id = `relay-opt-${i}`;
      el.setAttribute("role", "option");
      el.dataset.index = i;
      if (o.page) {
        el.classList.toggle("current", o.page.id === pageId());
        el.innerHTML = `${TICK}<span class="name"></span>`;
        el.querySelector(".name").textContent = o.page.name;
      } else {
        el.classList.add("add");
        el.innerHTML = `${PLUS}<span class="name"></span>`;
        const name = el.querySelector(".name");
        // Adding needs a name: until something is typed, the option says so and is disabled.
        if (o.add) name.append("Add ", Object.assign(document.createElement("b"), { textContent: `“${o.add}”` }));
        else {
          name.textContent = "Type to add a page…";
          el.classList.add("disabled");
          el.setAttribute("aria-disabled", "true");
        }
      }
      return el;
    });
    const parts = [];
    if (els.length > 1) parts.push(...els.slice(0, -1));
    else parts.push(Object.assign(document.createElement("div"), { className: "menu-empty", textContent: "No matching pages" }));
    // Add stays pinned to the bottom while a long list of pages scrolls above it.
    const foot = Object.assign(document.createElement("div"), { className: "menu-foot" });
    foot.append(document.createElement("hr"), els.at(-1));
    parts.push(foot);
    menu.replaceChildren(...parts);
    menu.style.left = `${pageBox.offsetLeft}px`; // line it up with the field
    highlight(active);
  }
  const usable = (i) => options[i] && (options[i].page || options[i].add);
  // Moves to option i, or (with step) on to the next usable one in that direction.
  function highlight(i, step = 0) {
    const n = options.length;
    i = ((i % n) + n) % n;
    for (let k = 0; step && k < n && !usable(i); k++) i = (((i + step) % n) + n) % n;
    active = usable(i) ? i : -1;
    menu.querySelectorAll(".option").forEach((el) => el.setAttribute("aria-selected", String(+el.dataset.index === active)));
    const el = menu.querySelector(`#relay-opt-${active}`);
    pageInput.setAttribute("aria-activedescendant", el ? el.id : "");
    el?.scrollIntoView({ block: "nearest" });
  }
  // Cloud mode, not connected yet: the picker connects instead of opening.
  const connectFromPicker = () => {
    pageInput.blur();
    connect().catch((e) => e.message !== "Not connected" && say(e.message, true));
  };
  const openMenu = () => {
    if (isOpen()) return;
    if (CLOUD && !connected()) return connectFromPicker();
    hideTip();
    typed = false;
    renderMenu();
    pageBox.classList.add("open");
    menu.classList.add("open");
    pageInput.setAttribute("aria-expanded", "true");
    loadPages(); // pick up pages added or renamed since
  };
  // Closing without a choice puts the current page's name back: it's never empty.
  // Typing widens the field to a fixed width (room to type a name without the bar
  // jittering per keystroke); closing settles it back to the page's name. Both ease.
  const resizeBox = (change) => {
    const before = pageBox.getBoundingClientRect().width;
    change();
    const after = pageBox.getBoundingClientRect().width;
    if (Math.abs(after - before) < 1 || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    pageBox.animate([{ width: `${before}px` }, { width: `${after}px` }], RESIZE);
  };
  const closeMenu = () => {
    resizeBox(() => {
      pageBox.classList.remove("editing");
      setText(pageLabel());
    });
    pageBox.classList.remove("open");
    menu.classList.remove("open");
    pageInput.setAttribute("aria-expanded", "false");
    pageInput.removeAttribute("aria-activedescendant");
    typed = false;
    setText(pageLabel());
  };
  const choose = (page) => {
    store.set(pageKey(), page.id);
    closeMenu();
    pageInput.blur();
    showPage();
  };
  async function commit(i = active) {
    const o = options[i];
    if (!o || (!o.page && !o.add)) return; // nothing highlighted, or Add without a name
    if (o.page) return choose(o.page);
    try {
      if (CLOUD) {
        const page = await cloudApi("/pages", { method: "POST", body: JSON.stringify({ name: o.add }) });
        if (!pages.some((p) => p.id === page.id)) pages.push(page);
        choose(page);
        return say(`Added ${page.name}`);
      }
      const res = await fetch(`${SERVER}/api/pages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: o.add }),
      });
      // A relay started before pages existed doesn't have this endpoint.
      if (res.status === 404) throw new Error("relay is out of date, run /relay to restart it");
      if (!res.ok) throw new Error(res.statusText);
      const page = await res.json();
      if (!pages.some((p) => p.id === page.id)) pages.push(page);
      choose(page);
      say(`Added ${page.name}`);
    } catch (e) {
      say(`Couldn't add a page: ${e.message || e}`, true);
    }
  }

  pageInput.addEventListener("focus", () => {
    // Not openMenu() then select(): select() would focus the field again, and round it goes.
    if (CLOUD && !connected()) return connectFromPicker();
    openMenu();
    pageInput.select();
  });
  pageInput.addEventListener("pointerdown", () => {
    if (root.activeElement === pageInput && !isOpen()) openMenu();
  });
  pageInput.addEventListener("input", () => {
    if (!pageBox.classList.contains("editing")) resizeBox(() => pageBox.classList.add("editing"));
    typed = true;
    sizer.textContent = pageInput.value || " ";
    if (!isOpen()) openMenu();
    typed = true;
    renderMenu();
  });
  pageInput.addEventListener("keydown", (e) => {
    e.stopPropagation(); // keep the app's own shortcuts out of it
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!isOpen()) return openMenu();
      const step = e.key === "ArrowDown" ? 1 : -1;
      highlight(active < 0 ? (step > 0 ? 0 : -1) : active + step, step);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (isOpen()) commit();
      else openMenu();
    } else if (e.key === "Escape") {
      e.preventDefault();
      closeMenu();
      pageInput.blur();
    }
  });
  pageInput.addEventListener("blur", () => {
    if (isOpen()) closeMenu();
  });
  $(".chev-btn").addEventListener("pointerdown", (e) => {
    e.preventDefault(); // keep focus where it is
    if (isOpen()) {
      closeMenu();
      pageInput.blur();
    } else pageInput.focus();
  });
  // Options are picked with the pointer without taking focus from the field.
  menu.addEventListener("pointerdown", (e) => e.preventDefault());
  menu.addEventListener("pointermove", (e) => {
    const el = e.target.closest(".option");
    if (el && !el.classList.contains("disabled") && +el.dataset.index !== active) highlight(+el.dataset.index);
  });
  menu.addEventListener("click", (e) => {
    const el = e.target.closest(".option");
    if (el) commit(+el.dataset.index);
  });
  loadPages();

  // Delayed tooltips for the icon controls.
  const tip = $(".tip");
  var tipTimer; // var: hideTip can run before this line (the page menu uses it)
  function hideTip() {
    clearTimeout(tipTimer);
    tip.classList.remove("show");
  }
  for (const el of root.querySelectorAll("[data-tip]")) {
    el.addEventListener("pointerenter", () => {
      if (host.classList.contains("dragging") || el.classList.contains("open")) return; // not over its own open list
      clearTimeout(tipTimer);
      tipTimer = setTimeout(() => {
        tip.replaceChildren(el.dataset.tip, ...(el.dataset.key ? [Object.assign(document.createElement("kbd"), { textContent: el.dataset.key })] : []));
        // Centred on the control, but at least 8px inside the window; the tail still
        // points at the control.
        const r = el.getBoundingClientRect();
        const box = tip.offsetParent.getBoundingClientRect();
        const w = tip.offsetWidth;
        const want = r.left + r.width / 2;
        const at = Math.max(8 + w / 2, Math.min(innerWidth - 8 - w / 2, want));
        tip.style.left = `${Math.round(at - box.left)}px`;
        tip.style.setProperty("--tail", `${Math.round(Math.max(10, Math.min(w - 10, w / 2 + want - at)))}px`);
        tip.classList.add("show");
      }, 400);
    });
    el.addEventListener("pointerleave", hideTip);
    el.addEventListener("pointerdown", hideTip);
  }

  // Switch to the canvas tab if it's already open instead of opening another one.
  $(".canvas-link").addEventListener("click", (e) => {
    e.preventDefault();
    const url = canvasUrl();
    // The extension can find the canvas however it was opened (a bookmark, the projects
    // page, another site's toolbar) and switch to it.
    if (EXT && extAlive())
      return void chrome.runtime.sendMessage({ type: "open-canvas", url }).then((r) => !r?.ok && window.open(url, "_blank"), () => window.open(url, "_blank"));
    // Otherwise only by name: a tab this toolbar opened, or that the canvas named itself.
    const name = CLOUD ? `relay-canvas-${conn?.project.id || "projects"}` : CANVAS_TAB;
    const tab = window.open("", name); // finds the open canvas tab, or opens a blank one
    if (!tab) return void window.open(url, "_blank"); // popup blocked: plain new tab
    let blank = true;
    try {
      blank = tab.location.href === "about:blank";
    } catch {
      blank = false; // cross-origin, so it's the canvas that's already open
    }
    if (blank) tab.location.replace(url);
    tab.focus();
  });
  addEventListener(
    "keydown",
    (e) => {
      if (e.altKey && e.shiftKey && e.code === "KeyS") {
        e.preventDefault();
        snap();
      }
    },
    true,
  );

  // `/relay off` broadcasts "off"; take the toolbar down without waiting for a reload.
  if (!CLOUD) try {
    const events = new EventSource(`${SERVER}/api/events`);
    events.addEventListener("canvas", () => loadPages()); // pages added or renamed on the canvas
    events.addEventListener("off", () => {
      host.remove();
      events.close();
      window.__relay = false;
      delete window.relay;
    });
    // Relay restarts itself when it's updated, so ride out a short gap (the browser
    // reconnects on its own); only give up if it stays gone.
    let failures = 0;
    events.onopen = () => {
      if (failures) loadPages(); // back after a restart: pages may have changed meanwhile
      failures = 0;
    };
    events.onerror = () => {
      if (++failures > 5) events.close();
    };
  } catch {}

  const mount = () => {
    document.body.appendChild(host);
    place(corner, false);
    setDevice(device);
  };
  if (document.body) mount();
  else addEventListener("DOMContentLoaded", mount);

  window.relay = { snap, capture };
})();
