// Image snapshots: a picture (a phone simulator's screen, a Flutter app, a design
// export) kept as a snapshot. It's stored as a tiny page holding just the image at its
// real size, so everything a page snapshot has (the canvas card, its picture, links,
// comments pinned to a spot) works for it unchanged. Runs in browsers and in Node.

const ascii = (b, i, n) => String.fromCharCode(...b.subarray(i, i + n));
const u16be = (b, i) => (b[i] << 8) | b[i + 1];
const u32be = (b, i) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
const u16le = (b, i) => b[i] | (b[i + 1] << 8);
const u24le = (b, i) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);

/**
 * The type and pixel size of a PNG, JPEG, WebP or GIF, read from its header; null if
 * it's none of those.
 * @param {Uint8Array} b
 * @returns {{ mime: string, w: number, h: number } | null}
 */
export function imageSize(b) {
  if (!(b instanceof Uint8Array) || b.length < 24) return null;
  // PNG: the IHDR chunk comes first.
  if (b[0] === 0x89 && ascii(b, 1, 3) === "PNG" && ascii(b, 12, 4) === "IHDR") return { mime: "image/png", w: u32be(b, 16), h: u32be(b, 20) };
  if (ascii(b, 0, 4) === "GIF8") return { mime: "image/gif", w: u16le(b, 6), h: u16le(b, 8) };
  if (ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP") {
    const kind = ascii(b, 12, 4);
    if (kind === "VP8X") return { mime: "image/webp", w: u24le(b, 24) + 1, h: u24le(b, 27) + 1 };
    if (kind === "VP8L") {
      const bits = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24);
      return { mime: "image/webp", w: (bits & 0x3fff) + 1, h: ((bits >> 14) & 0x3fff) + 1 };
    }
    if (kind === "VP8 ") return { mime: "image/webp", w: u16le(b, 26) & 0x3fff, h: u16le(b, 28) & 0x3fff };
    return null;
  }
  // JPEG: walk the segments to the frame header (SOF0–SOF15, not DHT/JPG/DAC).
  if (b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) return null;
      const marker = b[i + 1];
      if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01 || marker === 0xff) {
        i += marker === 0xff ? 1 : 2;
        continue;
      }
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { mime: "image/jpeg", w: u16be(b, i + 7), h: u16be(b, i + 5) };
      i += 2 + u16be(b, i + 2);
    }
  }
  return null;
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function base64(b) {
  let out = "";
  for (let i = 0; i < b.length; i += 3) {
    const n = (b[i] << 16) | ((b[i + 1] ?? 0) << 8) | (b[i + 2] ?? 0);
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + (i + 1 < b.length ? B64[(n >> 6) & 63] : "=") + (i + 2 < b.length ? B64[n & 63] : "=");
  }
  return out;
}
const escapeHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

/**
 * A snapshot from an image: `{ html, meta }`, ready to save or upload like any snapshot.
 * `scale` is the image's pixels per point (3 for an iPhone screenshot), so a 1179×2556
 * screenshot shows at the 393×852 the phone's screen is. `source` says where it came
 * from ("iPhone 16 Pro · iOS Simulator") and shows where a page snapshot shows its
 * address.
 * @param {{ bytes: Uint8Array, scale?: number, title?: string, source?: string }} o
 */
export function imageSnapshot({ bytes, scale = 1, title = "", source = "" }) {
  const size = imageSize(bytes);
  if (!size) throw new Error("That isn't a PNG, JPEG, WebP or GIF image");
  const s = Number(scale) > 0 && Number(scale) <= 8 ? Number(scale) : 1;
  const w = Math.max(1, Math.round(size.w / s));
  const h = Math.max(1, Math.round(size.h / s));
  const html =
    `<!doctype html>\n<html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>` +
    `<style>html,body{margin:0;background:#fff}img{display:block;width:${w}px;height:${h}px}</style></head>` +
    `<body><img alt="${escapeHtml(title || source || "Image")}" src="data:${size.mime};base64,${base64(bytes)}"></body></html>\n`;
  return {
    html,
    meta: {
      kind: "image",
      url: "",
      title: String(title),
      source: String(source),
      image: { w: size.w, h: size.h, scale: s, mime: size.mime },
      viewport: { w, h },
      scroll: { x: 0, y: 0 },
      docHeight: h,
    },
  };
}
