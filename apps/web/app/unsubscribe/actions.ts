"use server";
import { db } from "@/lib/db";
import { validUnsubscribe } from "@/lib/comment-emails";

export async function setCommentEmails(u: string, t: string, on: boolean) {
  if (!/^[0-9a-f-]{36}$/.test(u) || !validUnsubscribe(u, t)) return { ok: false };
  await db.q("update profiles set comment_emails = $2 where id = $1", [u, on]);
  return { ok: true };
}
