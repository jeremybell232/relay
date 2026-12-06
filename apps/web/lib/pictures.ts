// Pictures taken in the cloud: for snapshots that arrive without one (straight from a
// browser, or from a computer without Chrome). A queue message per snapshot; the
// consumer (app/api/queues/pictures) renders it with headless Chromium, using the same
// code the relay CLI uses (packages/server/src/picture.js).
import { send } from "@vercel/queue";
import type { Browser } from "puppeteer-core";
import { takePicture } from "@relay/server/picture.js";
import { db } from "@/lib/db";
import { attachPicture, readHtml, storePicture } from "@/lib/snapshots";
import { fontConfig } from "@/lib/font-config";

export const PICTURES_TOPIC = "pictures";

// Ask for a picture. A short delay leaves room for a relay CLI's own picture, which
// usually follows its upload within seconds; if one arrives, the job finds it and stops.
export async function queuePicture(projectId: string, snapshotId: string, { delaySeconds = 20 } = {}) {
  try {
    await send(PICTURES_TOPIC, { projectId, snapshotId }, { idempotencyKey: `${projectId}:${snapshotId}`, delaySeconds });
  } catch (e) {
    console.warn("[relay] couldn't queue a picture", snapshotId, e); // the snapshot still works: canvases show the live page
  }
}

// Chromium reads fontconfig from FONTCONFIG_PATH; point it at a config that adds fonts/
// (shipped with the function: next.config.ts) to the Open Sans it comes with.
async function useOurFonts() {
  const fs = await import("node:fs/promises");
  const path = await import("node:path");
  const os = await import("node:os");
  const candidates = [path.join(process.cwd(), "fonts"), path.join(process.cwd(), "apps/web/fonts")];
  const ours = (await Promise.all(candidates.map((d) => fs.stat(path.join(d, "Inter.ttf")).then(() => d, () => null)))).find(Boolean);
  if (!ours) return console.warn("[relay] fonts/ not found; pictures will use Chromium's own fonts");
  const dir = path.join(os.tmpdir(), "relay-fontconfig");
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, "fonts.conf"), fontConfig([path.join(os.tmpdir(), "fonts"), ours], path.join(os.tmpdir(), "fonts-cache")));
  process.env.FONTCONFIG_PATH = dir;
}

let browser: Promise<Browser> | null = null;
async function getBrowser() {
  browser ??= (async () => {
    const puppeteer = (await import("puppeteer-core")).default;
    if (process.env.VERCEL || process.platform === "linux") {
      await useOurFonts();
      const chromium = (await import("@sparticuz/chromium")).default;
      return puppeteer.launch({ args: chromium.args, executablePath: await chromium.executablePath(), headless: true });
    }
    // Local development: the Chrome on this machine.
    const executablePath = process.env.RELAY_CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
    return puppeteer.launch({ executablePath, headless: true, args: ["--no-first-run", "--disable-gpu"] });
  })();
  const b = await browser.catch((e) => {
    browser = null;
    throw e;
  });
  if (!b.connected) {
    browser = null;
    return getBrowser();
  }
  return b;
}

/** Renders and attaches a snapshot's picture. "skipped": gone, or it already has one (unless `force`). */
export async function renderPicture(projectId: string, snapshotId: string, { force = false } = {}): Promise<"done" | "skipped"> {
  const [row] = await db.q(
    `select s.html_sha, s.picture_sha, s.meta, s.deleted_at, p.org_id
       from snapshots s join projects p on p.id = s.project_id
      where s.project_id = $1 and s.id = $2`,
    [projectId, snapshotId],
  );
  if (!row || row.deleted_at || (row.picture_sha && !force)) return "skipped";
  const html = await readHtml(row.org_id, row.html_sha);
  const b = await getBrowser();
  const page = await b.newPage();
  try {
    const session = await page.createCDPSession();
    const cdp = {
      send: (method: string, params?: object) => session.send(method as any, params as any),
      on(event: string, fn: (p: any) => void) {
        session.on(event as any, fn);
        return () => void session.off(event as any, fn);
      },
    };
    const pic = await takePicture(cdp, { html, meta: row.meta });
    const sha = await storePicture(row.org_id, pic.data);
    // Someone else's picture may have landed meanwhile; keep theirs.
    const [still] = await db.q("select picture_sha from snapshots where project_id = $1 and id = $2", [projectId, snapshotId]);
    if (still?.picture_sha && still.picture_sha !== row.picture_sha) return "skipped";
    await attachPicture(projectId, snapshotId, sha, pic);
    return "done";
  } finally {
    await page.close().catch(() => {});
  }
}
