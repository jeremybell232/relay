import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { HttpError } from "@/lib/access";
import { checkCaptureToken, isExtension, olderThan } from "@relay/server/capture-tokens.js";

// The /api/capture/* routes: called by the relay toolbar running on someone's website
// (client/relay.js in cloud mode) with a capture token, never with cookies. Any site
// may call them (CORS), but a token only works from the site it was made for.

export type Capture = { userId: string; projectId: string; orgId: string; origin: string };

// The oldest relay extension these routes still work with. Store updates reach people
// over hours or days, so a change older extensions can't follow raises this, and they
// get a clear "update" message instead of failing in odd ways. The extension sends its
// version in x-relay-extension (0.1.0 sent none).
export const MIN_EXTENSION_VERSION = "0.1.0";

export async function captureCaller(req: Request): Promise<Capture> {
  const auth = req.headers.get("authorization") || "";
  let who: Capture;
  try {
    who = await checkCaptureToken(db.q, { token: auth.startsWith("Bearer ") ? auth.slice(7).trim() : "", origin: req.headers.get("origin") });
  } catch (e: any) {
    throw e?.status ? new HttpError(e.status, e.message) : e;
  }
  if (isExtension(who.origin) && olderThan(req.headers.get("x-relay-extension") || "0.1.0", MIN_EXTENSION_VERSION))
    throw new HttpError(426, "Update the relay extension to keep snapping: open chrome://extensions and click Update (Chrome also does it on its own within a few hours).");
  return who;
}

const corsHeaders = (req: Request) => ({
  "Access-Control-Allow-Origin": req.headers.get("origin") || "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, content-type, x-relay-extension",
  "Access-Control-Max-Age": "600",
  Vary: "Origin",
});

// Wraps a capture route: CORS on every answer, errors as JSON.
export function captureRoute<A extends unknown[]>(fn: (req: Request, ...args: A) => Promise<Response>) {
  return async (req: Request, ...args: A) => {
    let res: Response;
    try {
      res = await fn(req, ...args);
    } catch (e: any) {
      if (e instanceof HttpError) res = NextResponse.json({ error: e.message }, { status: e.status });
      else {
        console.error(e);
        res = NextResponse.json({ error: "Something went wrong" }, { status: 500 });
      }
    }
    for (const [k, v] of Object.entries(corsHeaders(req))) res.headers.set(k, v);
    return res;
  };
}

export const preflight = (req: Request) => new Response(null, { status: 204, headers: corsHeaders(req) });
