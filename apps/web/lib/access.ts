import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { supabaseForUser } from "@/lib/supabase/server";
import { db } from "@/lib/db";

export type Role = "owner" | "admin" | "editor" | "commenter";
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
    "select project_role_of(p.id, $2) as role, p.org_id from projects p where p.id = $1 and p.deleted_at is null",
    [projectId, userId],
  );
  if (!row?.role) throw new HttpError(404, "No such project"); // no access (or in the trash) reads the same as not there
  return { role: row.role, orgId: row.org_id };
}

export const canEdit = (role: Role) => role === "owner" || role === "admin" || role === "editor";

/**
 * Reading a project: as someone with access, or through its link when the link is
 * for anyone ("can view"; signed in or not). Who it is (userId) is null when signed out.
 * Changes still need projectRole, or this with a signed-in caller.
 */
export async function readAccess(req: Request, projectId: string): Promise<{ role: Role; orgId: string; userId: string | null; viaLink: boolean }> {
  let userId: string | null = null;
  try {
    userId = (await caller(req)).userId;
  } catch (e) {
    if (!(e instanceof HttpError) || e.status !== 401) throw e;
  }
  if (!/^[0-9a-f-]{36}$/.test(projectId)) throw new HttpError(404, "No such project");
  const [row] = await db.q(
    "select project_role_of(p.id, $2::uuid) as role, p.org_id, p.link_access from projects p where p.id = $1 and p.deleted_at is null",
    [projectId, userId],
  );
  if (row?.role) return { role: row.role, orgId: row.org_id, userId, viaLink: false };
  if (row?.link_access === "view") return { role: "commenter", orgId: row.org_id, userId, viaLink: true };
  throw new HttpError(userId ? 404 : 401, userId ? "No such project" : "Sign in first");
}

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
