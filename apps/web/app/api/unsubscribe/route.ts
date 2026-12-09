import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { validUnsubscribe } from "@/lib/comment-emails";

// Mail apps' one-click Unsubscribe (List-Unsubscribe-Post): turns comment emails off.
export async function POST(req: Request) {
  const q = new URL(req.url).searchParams;
  const u = q.get("u") || "";
  if (!/^[0-9a-f-]{36}$/.test(u) || !validUnsubscribe(u, q.get("t") || "")) return NextResponse.json({ error: "Bad link" }, { status: 400 });
  await db.q("update profiles set comment_emails = false where id = $1", [u]);
  return NextResponse.json({ ok: true });
}
