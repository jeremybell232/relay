import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { supabaseForUser } from "@/lib/supabase/server";
import { db } from "@/lib/db";

export type Role = "owner" | "editor" | "commenter";
export type Caller = { userId: string };

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

// Who's asking: a signed-in browser (session cookie), or the relay CLI / desktop app
// (Authorization: Bearer <token> from `relay login`).
export async function caller(req: Request): Promise<Caller> {
  const auth = req.headers.get("authorization");
  if (auth?.startsWith("Bearer ")) {
    const [row] = await db.q(
      "update api_tokens set last_used_at = now() where token_hash = $1 and revoked_at is null returning user_id",
      [tokenHash(auth.slice(7).trim())],
    );
    if (!row) throw new HttpError(401, "That token isn't valid any more. Run `relay login` again.");
    return { userId: row.user_id };
  }
  const supabase = await supabaseForUser();
  const { data } = await supabase.auth.getUser();
  if (!data.user) throw new HttpError(401, "Sign in first");
  return { userId: data.user.id };
}

export async function projectRole(projectId: string, userId: string): Promise<{ role: Role; orgId: string }> {
  if (!/^[0-9a-f-]{36}$/.test(projectId)) throw new HttpError(404, "No such project");
  const [row] = await db.q(
    "select m.role, p.org_id from projects p join memberships m on m.org_id = p.org_id and m.user_id = $2 where p.id = $1 and p.deleted_at is null",
    [projectId, userId],
  );
  if (!row) throw new HttpError(404, "No such project"); // not a member (or in the trash) reads the same as not there
  return { role: row.role, orgId: row.org_id };
}

export const canEdit = (role: Role) => role === "owner" || role === "editor";

// Wraps a route handler: errors become JSON responses with the right status.
export function route<A extends unknown[]>(fn: (req: Request, ...args: A) => Promise<Response>) {
  return async (req: Request, ...args: A) => {
    try {
      return await fn(req, ...args);
    } catch (e: any) {
      // HttpError, or the shared server code's errors (plain Errors with a 4xx status).
      if (e instanceof HttpError || (Number.isInteger(e?.status) && e.status >= 400 && e.status < 500))
        return NextResponse.json({ error: e.message }, { status: e.status });
      console.error(e);
      return NextResponse.json({ error: "Something went wrong" }, { status: 500 });
    }
  };
}
