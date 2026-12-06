import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { HttpError } from "@/lib/access";
import { checkCaptureToken } from "@relay/server/capture-tokens.js";

// The /api/capture/* routes: called by the relay toolbar running on someone's website
// (client/relay.js in cloud mode) with a capture token, never with cookies. Any site
// may call them (CORS), but a token only works from the site it was made for.

export type Capture = { userId: string; projectId: string; orgId: string; origin: string };

export async function captureCaller(req: Request): Promise<Capture> {
  const auth = req.headers.get("authorization") || "";
  try {
    return await checkCaptureToken(db.q, { token: auth.startsWith("Bearer ") ? auth.slice(7).trim() : "", origin: req.headers.get("origin") });
  } catch (e: any) {
    throw e?.status ? new HttpError(e.status, e.message) : e;
  }
}

const corsHeaders = (req: Request) => ({
  "Access-Control-Allow-Origin": req.headers.get("origin") || "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, content-type",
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
