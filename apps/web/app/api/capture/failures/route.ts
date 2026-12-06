import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { captureCaller, captureRoute, preflight } from "@/lib/capture";
import { isExtension } from "@relay/server/capture-tokens.js";

// A snap that failed, reported by the toolbar (see capture_failures). Kept short and
// free of page content; at most a few per minute per person.
const clip = (v: unknown, n: number) => (typeof v === "string" ? v.slice(0, n) : null);

export const POST = captureRoute(async (req: Request) => {
  const { userId, projectId, origin } = await captureCaller(req);
  const body = await req.json().catch(() => ({}));
  const [{ n }] = await db.q("select count(*)::int as n from capture_failures where user_id = $1 and created_at > now() - interval '1 minute'", [userId]);
  if (n >= 10) return NextResponse.json({ ok: true, dropped: true });
  const host = clip(body.host, 253)?.toLowerCase().replace(/[^a-z0-9.:-]/g, "") || null;
  const bytes = Number.isFinite(body.bytes) ? Math.max(0, Math.min(2 ** 31 - 1, Math.round(body.bytes))) : null;
  await db.q(
    "insert into capture_failures (user_id, project_id, source, version, stage, message, host, bytes) values ($1, $2, $3, $4, $5, $6, $7, $8)",
    [userId, projectId, isExtension(origin) ? "extension" : "snippet", clip(req.headers.get("x-relay-extension"), 20), clip(body.stage, 40) || "snap", clip(body.message, 500) || "unknown", host, bytes],
  );
  console.warn(JSON.stringify({ event: "capture_failure", stage: body.stage, host, message: clip(body.message, 200) }));
  return NextResponse.json({ ok: true }, { status: 201 });
});

export const OPTIONS = preflight;
