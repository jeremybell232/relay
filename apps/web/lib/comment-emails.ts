// Emails about new comments and replies (see commentNotices in packages/server for who
// gets one). Sent after the ops are saved, never holding up the request. Each person
// gets at most one email per thread every 10 minutes, only while they can still see the
// file, and only if they haven't turned these emails off. Being tagged (@) in a new
// comment always sends one.
import crypto from "node:crypto";
import { commentNotices } from "@relay/server/cloud-project.js";
import { splitMentions } from "@relay/core";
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

export async function emailNewComments(projectId: string, entries: { seq: number; op: any; tagged?: string[] }[], origin: string) {
  if (!canEmail() || !entries.some((e) => e.op.entity === "comments" && (e.op.kind === "create" || e.tagged))) return;
  const [project] = await db.q("select name, state, created_by, link_access from projects where id = $1 and deleted_at is null", [projectId]);
  if (!project) return;
  const state = typeof project.state === "string" ? JSON.parse(project.state) : project.state;
  const notices = commentNotices(state, entries, { creator: project.created_by });
  for (const n of notices) {
    const [author] = await db.q("select coalesce(nullif(name, ''), split_part(email, '@', 1)) as name from profiles where id = $1", [n.author]);
    const who = author?.name || "Someone";
    // Still on the file and wants these. Ids are compared as text: a tag's comes from
    // the browser. Someone with only the file's link has to have commented here already,
    // so a tag can't email just anyone.
    const here = project.link_access === "view" ? fileCommenters(state) : [];
    const people = await db.q(
      `select pr.id, pr.email from profiles pr
        where pr.id::text = any($2::text[]) and pr.comment_emails and pr.email is not null
          and (public.project_role_of($1, pr.id) is not null or pr.id::text = any($3::text[]))`,
      [projectId, [...n.to, ...n.tagged], here],
    );
    for (const person of people) {
      const isTag = n.tagged.includes(person.id);
      // One email per thread every few minutes, except that a new comment tagging you
      // always reaches you.
      const due = await db.q(
        `insert into comment_emails_sent (user_id, project_id, thread_id) values ($1, $2, $3)
         on conflict (user_id, project_id, thread_id) do update set sent_at = now()
           where comment_emails_sent.sent_at < now() - make_interval(mins => $4)
         returning 1`,
        [person.id, projectId, n.threadId, isTag && !n.isEdit ? 0 : QUIET_MINUTES],
      );
      if (!due.length) continue;
      const link = `${origin}/p/${projectId}#comment=${encodeURIComponent(n.threadId)}`;
      const unsubscribe = `${origin}/unsubscribe?u=${person.id}&t=${unsubscribeToken(person.id)}`;
      await sendEmail(person.email, commentEmail({ who, file: project.name, text: n.text, mentions: n.mentions, isReply: n.isReply, isTag, link, unsubscribe }));
    }
  }
}

const fileCommenters = (state: any): string[] => [
  ...new Set([...Object.values<any>(state.threads || {}), ...Object.values<any>(state.comments || {})].map((x) => x.author).filter(Boolean)),
] as string[];

export function commentEmail({ who, file, text: comment, mentions, isReply, isTag, link, unsubscribe }: { who: string; file: string; text: string; mentions: { id: string; name: string }[]; isReply: boolean; isTag: boolean; link: string; unsubscribe: string }) {
  const did = isTag ? "tagged you in a comment" : isReply ? "replied" : "commented";
  const why = isTag ? "you were tagged" : isReply ? "you're in this comment thread" : "you made this file";
  const subject = `${who} ${did} on ${file}`;
  const quote = comment.length > 600 ? `${comment.slice(0, 600)}…` : comment;
  const rich = splitMentions(quote, mentions).map((p: any) => (typeof p === "string" ? esc(p) : `<span style="color:#0d99ff">${esc(p.text)}</span>`)).join("");
  const html = `<div style="font:14px/1.5 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#1e1e1e;max-width:480px">
<p><strong>${esc(who)}</strong> ${did} on <strong>${esc(file)}</strong>:</p>
<p style="margin:0 0 16px;padding:12px 14px;border-radius:10px;background:#f5f5f5;white-space:pre-wrap">${rich}</p>
<p><a href="${esc(link)}" style="display:inline-block;padding:8px 14px;border-radius:6px;background:#1e1e1e;color:#fff;text-decoration:none">${isReply && !isTag ? "View reply" : "View comment"}</a></p>
<p style="color:#8f8f8f;font-size:12px">You're getting this because ${why}. <a href="${esc(unsubscribe)}" style="color:#8f8f8f">Turn off comment emails</a></p></div>`;
  return { subject, html, text: `${subject}:\n\n${quote}\n\n${link}\n\nTurn off comment emails: ${unsubscribe}`, unsubscribe };
}
