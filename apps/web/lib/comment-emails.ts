// Emails about new comments and replies (see commentNotices in packages/server for who
// gets one). Sent after the ops are saved, never holding up the request. Each person
// gets at most one email per thread every 10 minutes, only while they can still see the
// file, and only if they haven't turned these emails off.
import crypto from "node:crypto";
import { commentNotices } from "@relay/server/cloud-project.js";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { canEmail, esc, sendEmail } from "@/lib/email";

const QUIET_MINUTES = 10;

// A link that turns someone's comment emails off, without signing in: signed so only
// relay can make one.
export const unsubscribeToken = (userId: string) =>
  crypto.createHmac("sha256", env.supabaseServiceKey).update(`comment-emails:${userId}`).digest("base64url");
export const validUnsubscribe = (userId: string, token: string) => {
  const want = Buffer.from(unsubscribeToken(userId));
  const got = Buffer.from(String(token || ""));
  return want.length === got.length && crypto.timingSafeEqual(want, got);
};

export async function emailNewComments(projectId: string, entries: { seq: number; op: any }[], origin: string) {
  if (!canEmail() || !entries.some((e) => e.op.entity === "comments" && e.op.kind === "create")) return;
  const [project] = await db.q("select name, state, created_by from projects where id = $1 and deleted_at is null", [projectId]);
  if (!project) return;
  const state = typeof project.state === "string" ? JSON.parse(project.state) : project.state;
  const notices = commentNotices(state, entries, { creator: project.created_by });
  for (const n of notices) {
    const [author] = await db.q("select coalesce(nullif(name, ''), split_part(email, '@', 1)) as name from profiles where id = $1", [n.author]);
    const who = author?.name || "Someone";
    // Still on the file, wants these, and hasn't had one about this thread just now.
    const people = await db.q(
      `select pr.id, pr.email from profiles pr
        where pr.id = any($2::uuid[]) and pr.comment_emails and pr.email is not null
          and (public.project_role_of($1, pr.id) is not null
               or exists (select 1 from projects p where p.id = $1 and p.link_access = 'view'))`,
      [projectId, n.to],
    );
    for (const person of people) {
      const due = await db.q(
        `insert into comment_emails_sent (user_id, project_id, thread_id) values ($1, $2, $3)
         on conflict (user_id, project_id, thread_id) do update set sent_at = now()
           where comment_emails_sent.sent_at < now() - make_interval(mins => $4)
         returning 1`,
        [person.id, projectId, n.threadId, QUIET_MINUTES],
      );
      if (!due.length) continue;
      const link = `${origin}/p/${projectId}#comment=${encodeURIComponent(n.threadId)}`;
      const unsubscribe = `${origin}/unsubscribe?u=${person.id}&t=${unsubscribeToken(person.id)}`;
      const subject = `${who} ${n.isReply ? "replied" : "commented"} on ${project.name}`;
      const quote = n.text.length > 600 ? `${n.text.slice(0, 600)}…` : n.text;
      const html = `<div style="font:14px/1.5 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#1e1e1e;max-width:480px">
<p><strong>${esc(who)}</strong> ${n.isReply ? "replied" : "commented"} on <strong>${esc(project.name)}</strong>:</p>
<p style="margin:0 0 16px;padding:12px 14px;border-radius:10px;background:#f5f5f5;white-space:pre-wrap">${esc(quote)}</p>
<p><a href="${esc(link)}" style="display:inline-block;padding:8px 14px;border-radius:6px;background:#1e1e1e;color:#fff;text-decoration:none">${n.isReply ? "View reply" : "View comment"}</a></p>
<p style="color:#8f8f8f;font-size:12px">You're getting this because ${n.isReply ? "you're in this comment thread" : "you made this file"}. <a href="${esc(unsubscribe)}" style="color:#8f8f8f">Turn off comment emails</a></p></div>`;
      const text = `${subject}:\n\n${quote}\n\n${link}\n\nTurn off comment emails: ${unsubscribe}`;
      await sendEmail(person.email, { subject, html, text, unsubscribe });
    }
  }
}
