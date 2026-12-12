import { NextResponse } from "next/server";
import { readAccess, route } from "@/lib/access";
import { db } from "@/lib/db";
import { avatarColor } from "@/lib/avatar-color";

type Ctx = { params: Promise<{ id: string }> };

// Who's who on this file's comments: you, and a name for everyone who can comment on it
// or has (team members, people the file is shared with, past commenters). Names only:
// someone here through the file's link doesn't get anyone's email address. Each comes
// with their avatar colour (the same one the rest of the app gives them), and whether
// they can still open the file, so can be tagged (see emailNewComments).
export const GET = route(async (req: Request, { params }: Ctx) => {
  const { id } = await params;
  const { userId } = await readAccess(req, id);
  const rows = await db.q(
    `with ids as (
       select m.user_id as id from projects p join memberships m on m.org_id = p.org_id where p.id = $1
       union select pm.user_id from project_members pm where pm.project_id = $1
       union select $2::uuid where $2::uuid is not null
       union select (c.value->>'author')::uuid from projects p, jsonb_each(coalesce(p.state->'comments', '{}'::jsonb)) c
         where p.id = $1 and c.value->>'author' ~ '^[0-9a-f-]{36}$'
       union select (t.value->>'author')::uuid from projects p, jsonb_each(coalesce(p.state->'threads', '{}'::jsonb)) t
         where p.id = $1 and t.value->>'author' ~ '^[0-9a-f-]{36}$'
     )
     select pr.id, pr.name, pr.email,
            (public.project_role_of($1, pr.id) is not null or exists (select 1 from projects p where p.id = $1 and p.link_access = 'view')) as here
       from ids join profiles pr on pr.id = ids.id`,
    [id, userId ?? null],
  );
  const people: Record<string, { name: string; color: string; here: boolean }> = {};
  for (const r of rows) people[r.id] = { name: r.name || (r.email ? String(r.email).split("@")[0] : "Someone"), color: avatarColor(r.email || r.id), here: r.here };
  return NextResponse.json({ me: userId ?? null, people });
});
