import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { HttpError, route } from "@/lib/access";
import { exchangeLoginCode } from "@relay/server/cli-auth.js";

// `relay login`, last step: the CLI swaps its one-time code (and PKCE verifier) for a token.
export const POST = route(async (req: Request) => {
  const { code, verifier } = await req.json().catch(() => ({}));
  try {
    return NextResponse.json(await exchangeLoginCode(db.q, { code, verifier }));
  } catch (e: any) {
    if (e.status) throw new HttpError(e.status, e.message);
    throw e;
  }
});
