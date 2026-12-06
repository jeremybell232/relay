import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { HttpError, route, tokenHash } from "@/lib/access";

// `relay logout`: the token it was signed in with stops working.
export const POST = route(async (req: Request) => {
  const auth = req.headers.get("authorization");
  if (!auth?.startsWith("Bearer ")) throw new HttpError(401, "No token");
  await db.q("update api_tokens set revoked_at = now() where token_hash = $1 and revoked_at is null", [tokenHash(auth.slice(7).trim())]);
  return NextResponse.json({ ok: true });
});
