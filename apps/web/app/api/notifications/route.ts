import { NextResponse } from "next/server";
import { caller, HttpError, route } from "@/lib/access";
import { avatarColor } from "@/lib/avatar-color";
import { db } from "@/lib/db";
import { requestsFor } from "@relay/server/access-requests.js";
import { listNotifications, readNotifications } from "@relay/server/notifications.js";

// What's in your bell on the projects page, with the requests for access waiting for you.
export const GET = route(async (req: Request) => {
  const { userId } = await caller(req);
  const items = (await listNotifications(db, { userId })).map(({ email, ...i }) => ({ ...i, color: avatarColor(email || i.name) }));
  const requests = (await requestsFor(db.q, userId)).map((r: any) => ({ ...r, color: avatarColor(r.email || r.name) }));
  return NextResponse.json({ items, requests });
});

// { ids: [...] } or { all: true }: you've read these.
export const PUT = route(async (req: Request) => {
  const { userId } = await caller(req);
  const { ids, all } = await req.json();
  if (all !== true && !Array.isArray(ids)) throw new HttpError(400, "Say which");
  await readNotifications(db, { userId, ids: all === true ? null : ids });
  return NextResponse.json({ ok: true });
});
