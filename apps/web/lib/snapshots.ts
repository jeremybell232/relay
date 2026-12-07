import { createHash, randomBytes } from "node:crypto";
import { supabaseAdmin } from "@/lib/supabase/server";
import { db } from "@/lib/db";
import { HttpError } from "@/lib/access";
import { objectPath, snapshotMeta } from "@/lib/project";

export const BUCKET = "snapshots";
export const MAX_HTML = 25 * 1024 * 1024;
const SHA_RE = /^[0-9a-f]{64}$/;

export const newSnapshotId = () => `${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
export const sha256 = (buf: Buffer | string) => createHash("sha256").update(buf).digest("hex");

const storage = () => supabaseAdmin().storage.from(BUCKET);

// Signed upload URLs for whichever of a snapshot's files the team doesn't have yet.
// Files are keyed by content, so a snapshot captured twice is stored once.
export async function prepareUploads(orgId: string, files: { html_sha?: string | null; picture_sha?: string | null }) {
  const want: [string, "html" | "webp"][] = [];
  if (files.html_sha) want.push([files.html_sha, "html"]);
  if (files.picture_sha) want.push([files.picture_sha, "webp"]);
  if (!want.length) throw new HttpError(400, "Nothing to upload");
  const uploads: Record<string, { path: string; token: string; signedUrl: string }> = {};
  for (const [sha, ext] of want) {
    if (!SHA_RE.test(sha)) throw new HttpError(400, `Bad ${ext} hash`);
    const path = objectPath(orgId, sha, ext);
    const { data: exists } = await storage().exists(path);
    if (exists) continue;
    const { data, error } = await storage().createSignedUploadUrl(path, { upsert: true });
    if (error || !data) throw new HttpError(500, `Couldn't prepare the upload: ${error?.message}`);
    uploads[ext] = { path, token: data.token, signedUrl: data.signedUrl };
  }
  return uploads;
}

// Checks an uploaded snapshot page really is what its hash says.
export async function verifyHtml(orgId: string, sha: string) {
  if (!SHA_RE.test(sha)) throw new HttpError(400, "Bad html hash");
  const { data, error } = await storage().download(objectPath(orgId, sha, "html"));
  if (error || !data) throw new HttpError(400, "The page wasn't uploaded");
  const buf = Buffer.from(await data.arrayBuffer());
  if (buf.length > MAX_HTML) throw new HttpError(413, "Snapshots can be up to 25 MB");
  if (sha256(buf) !== sha) throw new HttpError(400, "The uploaded page doesn't match its hash");
}

export async function readHtml(orgId: string, sha: string) {
  const { data, error } = await storage().download(objectPath(orgId, sha, "html"));
  if (error || !data) throw new HttpError(404, "Not found");
  return Buffer.from(await data.arrayBuffer());
}

export async function pictureExists(orgId: string, sha: string) {
  if (!SHA_RE.test(String(sha))) return false;
  const { data } = await storage().exists(objectPath(orgId, sha, "webp"));
  return !!data;
}

export async function readPicture(orgId: string, sha: string) {
  const { data, error } = await storage().download(objectPath(orgId, sha, "webp"));
  if (error || !data) throw new HttpError(404, "Not found");
  return Buffer.from(await data.arrayBuffer());
}


const cleanMeta = (meta: any) => ({
  url: String(meta?.url || "").slice(0, 2000),
  title: String(meta?.title || "").slice(0, 300),
  viewport: meta?.viewport && { w: Number(meta.viewport.w) || 1280, h: Number(meta.viewport.h) || 800 },
  scroll: meta?.scroll && { x: Number(meta.scroll.x) || 0, y: Number(meta.scroll.y) || 0 },
  docHeight: Number(meta?.docHeight) || undefined,
  pageHeight: Number(meta?.pageHeight) || undefined,
  preview: meta?.preview && { w: Number(meta.preview.w) || 0, h: Number(meta.preview.h) || 0, r: meta.preview.r },
  createdAt: typeof meta?.createdAt === "string" ? meta.createdAt : new Date().toISOString(),
  // An image snapshot (a simulator screenshot, a Flutter app): where it came from, and
  // the image's own size.
  ...(meta?.kind === "image"
    ? {
        kind: "image",
        source: String(meta?.source || "").slice(0, 200),
        image: meta?.image && { w: Number(meta.image.w) || 0, h: Number(meta.image.h) || 0, scale: Number(meta.image.scale) || 1, mime: String(meta.image.mime || "").slice(0, 40), ...(Number(meta.image.elements) > 0 ? { elements: Number(meta.image.elements) } : {}) },
      }
    : {}),
});

export async function insertSnapshot(projectId: string, userId: string, s: { id?: string; meta: any; label?: string; html_sha: string; picture_sha?: string | null; page?: string | null }) {
  const id = s.id && /^[a-z0-9-]{1,64}$/.test(s.id) ? s.id : newSnapshotId();
  const page = typeof s.page === "string" && /^[\w-]{1,64}$/.test(s.page) ? s.page : null;
  const [row] = await db.q(
    `insert into snapshots (project_id, id, label, meta, html_sha, picture_sha, page_hint, created_by)
     values ($1, $2, $3, $4::text::jsonb, $5, $6, $7, $8)
     on conflict (project_id, id) do update set deleted_at = null
     returning *`,
    [projectId, id, String(s.label ?? s.meta?.label ?? "").replace(/\s+/g, " ").trim().slice(0, 200), JSON.stringify(cleanMeta(s.meta)), s.html_sha, s.picture_sha || null, page, userId],
  );
  return snapshotMeta(row);
}

// A snapshot's picture is in storage: record it and tell open canvases. Only the first
// one counts (the relay CLI and the cloud may both take one).
export async function attachPicture(projectId: string, id: string, sha: string, size: { w: number; h: number; r?: number }) {
  const preview = { w: Math.round(size.w) || 0, h: Math.round(size.h) || 0, r: Number(size.r) || 1 };
  const [row] = await db.q(
    `update snapshots set picture_sha = $3,
       meta = meta || jsonb_build_object('preview', $4::text::jsonb, 'pageHeight', $5::int)
     where project_id = $1 and id = $2 returning *`,
    [projectId, id, sha, JSON.stringify(preview), preview.h || null],
  );
  if (!row) return null;
  const meta = snapshotMeta(row);
  const { broadcast } = await import("@/lib/project");
  await broadcast(projectId, "updated", meta);
  return meta;
}

export async function storePicture(orgId: string, data: Buffer) {
  const sha = sha256(data);
  const { error } = await storage().upload(objectPath(orgId, sha, "webp"), data, { contentType: "image/webp", upsert: true });
  if (error) throw new Error(`Couldn't store the picture: ${error.message}`);
  return sha;
}
