import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { caller, route } from "@/lib/access";

// Who you are, your teams and their projects (for `relay whoami` / `relay projects`).
export const GET = route(async (req: Request) => {
  const { userId } = await caller(req);
  const [me] = await db.q("select email, name from profiles where id = $1", [userId]);
  const rows = await db.q(
    `select o.id as org_id, o.name as org_name, m.role, p.id, p.name, p.updated_at
       from memberships m join orgs o on o.id = m.org_id
       left join projects p on p.org_id = o.id and p.deleted_at is null
      where m.user_id = $1
      order by o.created_at, p.updated_at desc nulls last`,
    [userId],
  );
  const teams = new Map<string, any>();
  for (const r of rows) {
    if (!teams.has(r.org_id)) teams.set(r.org_id, { id: r.org_id, name: r.org_name, role: r.role, projects: [] });
    if (r.id) teams.get(r.org_id).projects.push({ id: r.id, name: r.name, updatedAt: r.updated_at });
  }
  // Files shared with you on their own (you're not on their team).
  const shared = await db.q(
    `select p.id, p.name, p.updated_at, pm.role, o.name as team
       from project_members pm join projects p on p.id = pm.project_id and p.deleted_at is null
       join orgs o on o.id = p.org_id
      where pm.user_id = $1 and not exists (select 1 from memberships m where m.org_id = p.org_id and m.user_id = $1)
      order by p.updated_at desc`,
    [userId],
  );
  return NextResponse.json({
    email: me?.email ?? null,
    name: me?.name ?? null,
    teams: [...teams.values()],
    shared: shared.map((p: any) => ({ id: p.id, name: p.name, team: p.team, role: p.role, updatedAt: p.updated_at })),
  });
});
