// Emails about new comments, replies and resolved threads (see commentNotices in packages/server for who
// hears about one, and comment-batches.js for when). Runs after the ops are saved, never
// holding up the request. What's new on a file goes to each person in one email, only
// while they can still see the file, and only if they haven't turned these emails off.
import crypto from "node:crypto";
import { send } from "@vercel/queue";
import { splitMentions } from "@relay/core";
import { commentNotices } from "@relay/server/cloud-project.js";
import { WAIT_MINUTES, addNotices, dueNotices, returnNotices } from "@relay/server/comment-batches.js";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { canEmail, esc, sendEmail } from "@/lib/email";

// A link that turns someone's comment emails off, without signing in: signed so only
// relay can make one.
export const unsubscribeToken = (userId: string) =>
  crypto.createHmac("sha256", env.supabaseServiceKey).update(`comment-emails:${userId}`).digest("base64url");
export const validUnsubscribe = (userId: string, token: string) => {
  const want = Buffer.from(unsubscribeToken(userId));
  const got = Buffer.from(String(token || ""));
  return want.length === got.length && crypto.timingSafeEqual(want, got);
};

const TOPIC = "comment-emails"; // app/api/queues/comment-emails
type Batch = { projectId: string; userId: string; origin: string };
type Notice = { id: string; comment_id: string; kind: string };

export async function emailNewComments(projectId: string, entries: { seq: number; op: any; tagged?: string[]; resolved?: boolean }[], origin: string) {
  if (!canEmail() || !entries.some((e) => e.resolved || (e.op.entity === "comments" && (e.op.kind === "create" || e.tagged)))) return;
  const project = await fileOf(projectId);
  if (!project) return;
  type Kind = "comment" | "reply" | "tag" | "resolved";
  const news = new Map<string, { commentId: string; kind: Kind }[]>();
  for (const n of commentNotices(project.state, entries, { creator: project.created_by })) {
    const add = (id: string, kind: Kind) => news.set(id, [...(news.get(id) || []), { commentId: n.commentId, kind }]);
    for (const id of n.to) add(id, n.isResolved ? "resolved" : n.isReply ? "reply" : "comment");
    for (const id of n.tagged) add(id, "tag");
  }
  const people = await recipients(projectId, project, [...news.keys()]);
  for (const { id: userId } of people) {
    const batch = { projectId, userId, origin };
    const { send: now, wait } = await addNotices(db, { projectId, userId, notices: news.get(userId)! });
    if (now.length && !(await deliver(batch, now))) await later(batch);
    if (wait) await later(batch);
  }
}

// Sends the batch in a while. If it can't be put off, better now than never.
async function later(batch: Batch) {
  try {
    await send(TOPIC, batch, { delaySeconds: WAIT_MINUTES * 60 });
  } catch (e) {
    console.error("couldn't schedule comment emails; sending now", e);
    await deliver(batch, await dueNotices(db, { ...batch, force: true }));
  }
}

// A batch's time has come (the queue calls this). Throws if the email didn't go, so the
// queue tries again.
export async function sendBatch(batch: Batch) {
  if (!(await deliver(batch, await dueNotices(db, batch)))) throw new Error("comment email not sent");
}

// One email with all of these, as things stand now (comments edited since, or deleted;
// threads reopened).
// False if it should be tried again; the notices are waiting again then.
async function deliver({ projectId, userId, origin }: Batch, notices: Notice[]): Promise<boolean> {
  if (!notices.length) return true;
  try {
    const project = await fileOf(projectId);
    const [person] = project ? await recipients(projectId, project, [userId]) : [];
    if (!project || !person) return true;
    const { threads = {}, comments = {} } = project.state;
    // A resolved thread is shown by its first comment.
    const firstOf = (threadId: string) =>
      Object.values<any>(comments).filter((c) => c.threadId === threadId && !c.deleted).sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))[0];
    const items = notices
      .map((n) => {
        if (n.kind !== "resolved") return { kind: n.kind, c: comments[n.comment_id], by: comments[n.comment_id]?.author, at: comments[n.comment_id]?.createdAt };
        const t = threads[n.comment_id.slice("resolved:".length)];
        return { kind: n.kind, c: t?.resolved && t.resolvedBy !== userId ? firstOf(t.id) : null, by: t?.resolvedBy, at: t?.resolvedAt };
      })
      .filter(({ c }) => c && !c.deleted && threads[c.threadId] && !threads[c.threadId].deleted)
      .sort((a, b) => (a.at < b.at ? -1 : 1));
    if (!items.length) return true;
    const names = new Map(
      (await db.q("select id, coalesce(nullif(name, ''), split_part(email, '@', 1)) as name from profiles where id::text = any($1::text[])", [items.flatMap((i) => [i.by, i.c.author])])).map((r) => [r.id, r.name]),
    );
    const unsubscribe = `${origin}/unsubscribe?u=${userId}&t=${unsubscribeToken(userId)}`;
    const email = commentEmail({
      file: project.name,
      items: items.map(({ kind, c, by }) => ({ who: names.get(by) || "Someone", from: names.get(c.author) || "Someone", yours: c.author === userId, kind, text: c.text, mentions: c.mentions || [], threadId: c.threadId })),
      link: (threadId) => `${origin}/p/${projectId}${threadId ? `#comment=${encodeURIComponent(threadId)}` : ""}`,
      unsubscribe,
    });
    if (await sendEmail(person.email, email)) return true;
  } catch (e) {
    console.error("comment email failed", e);
  }
  await returnNotices(db, notices);
  return false;
}

async function fileOf(projectId: string) {
  const [p] = await db.q("select name, state, created_by, link_access from projects where id = $1 and deleted_at is null", [projectId]);
  return p ? { ...p, state: typeof p.state === "string" ? JSON.parse(p.state) : p.state } : null;
}

// Which of these people can be emailed about the file: they're still on it and want
// these. Ids are compared as text: a tag's comes from the browser. Someone with only the
// file's link has to have commented here already, so a tag can't email just anyone.
async function recipients(projectId: string, project: any, ids: string[]): Promise<{ id: string; email: string }[]> {
  if (!ids.length) return [];
  const all = [...Object.values<any>(project.state.threads || {}), ...Object.values<any>(project.state.comments || {})];
  const here = project.link_access === "view" ? [...new Set(all.map((x) => x.author).filter(Boolean))] : [];
  return db.q(
    `select pr.id, pr.email from profiles pr
      where pr.id::text = any($2::text[]) and pr.comment_emails and pr.email is not null
        and (public.project_role_of($1, pr.id) is not null or pr.id::text = any($3::text[]))`,
    [projectId, ids, here],
  );
}

type Item = { who: string; from: string; yours: boolean; kind: string; text: string; mentions: { id: string; name: string }[]; threadId: string };
const MOST = 20; // comments shown in one email
const WHY: Record<string, string> = { tag: "you were tagged", reply: "you're in this comment thread", resolved: "you're in this comment thread", comment: "you made this file" };

// "Sam commented on Checkout", or for several "Sam and Ana left 6 comments on Checkout
// and resolved 2". Item.who did it; Item.from wrote the comment shown.
export function commentEmail({ file, items, link, unsubscribe }: { file: string; items: Item[]; link: (threadId?: string) => string; unsubscribe: string }) {
  const one = items.length === 1;
  const who = [...new Set(items.map((i) => i.who))];
  const names = who.length > 3 ? `${who[0]}, ${who[1]} and ${who.length - 2} others` : who.length > 1 ? `${who.slice(0, -1).join(", ")} and ${who.at(-1)}` : who[0];
  const tagged = items.some((i) => i.kind === "tag");
  const done = items.filter((i) => i.kind === "resolved").length;
  const left = items.length - done;
  const many = (n: number) => `${n} comment${n === 1 ? "" : "s"}`;
  const did = !one ? (left ? `left ${many(left)}` : `resolved ${many(done)}`) : done ? `resolved ${items[0].yours ? "your" : "a"} comment` : items[0].kind === "tag" ? "tagged you in a comment" : items[0].kind === "reply" ? "replied" : "commented";
  const also = one ? [] : [...(left && done ? [`resolved ${done}`] : []), ...(tagged ? ["tagged you"] : [])];
  const rest = also.length > 1 ? `, ${also.join(" and ")}` : also.length ? ` and ${also[0]}` : "";
  const subject = `${names} ${did} on ${file}${rest}`;
  const why = one || items.every((i) => i.kind === items[0].kind && i.kind !== "reply" && i.kind !== "resolved") ? WHY[items[0].kind] : "you're part of these conversations";
  const cut = (t: string) => (t.length > 600 ? `${t.slice(0, 600)}…` : t);
  const rich = (i: Item) => splitMentions(cut(i.text), i.mentions).map((p: any) => (typeof p === "string" ? esc(p) : `<span style="color:#0d99ff">${esc(p.text)}</span>`)).join("");
  const button = (href: string, label: string) => `<a href="${esc(href)}" style="display:inline-block;padding:8px 14px;border-radius:6px;background:#1e1e1e;color:#fff;text-decoration:none">${label}</a>`;

  // Thread by thread, in the order they came.
  const shown = items.slice(0, MOST);
  const more = items.length - shown.length;
  const threads = [...new Set(shown.map((i) => i.threadId))].map((id) => ({ id, items: shown.filter((i) => i.threadId === id) }));
  const card = 'style="margin:0 0 12px;padding:12px 14px;border-radius:10px;background:#f5f5f5"';
  const body = one
    ? `<p style="margin:0 0 16px;padding:12px 14px;border-radius:10px;background:#f5f5f5;white-space:pre-wrap">${rich(items[0])}</p>
<p>${button(link(items[0].threadId), items[0].kind === "reply" ? "View reply" : "View comment")}</p>`
    : `${threads
        .map((t) => `<div ${card}>${t.items.map((i) => `<p style="margin:0 0 8px"><strong style="font-weight:500">${esc(i.from)}</strong>${i.kind === "resolved" ? ` <span style="color:#8f8f8f">· Resolved by ${esc(i.who)}</span>` : ""}<br><span style="white-space:pre-wrap">${rich(i)}</span></p>`).join("")}<a href="${esc(link(t.id))}" style="color:#0d99ff;text-decoration:none">View thread</a></div>`)
        .join("\n")}${more ? `<p>And ${more} more.</p>` : ""}
<p>${button(link(), "Open file")}</p>`;
  const html = `<div style="font:14px/1.5 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#1e1e1e;max-width:480px">
<p><strong>${esc(names)}</strong> ${did} on <strong>${esc(file)}</strong>${rest}:</p>
${body}
<p style="color:#8f8f8f;font-size:12px">You're getting this because ${why}. <a href="${esc(unsubscribe)}" style="color:#8f8f8f">Turn off comment emails</a></p></div>`;
  const plain = one ? `${cut(items[0].text)}\n\n${link(items[0].threadId)}` : `${threads.map((t) => `${t.items.map((i) => `${i.from}${i.kind === "resolved" ? ` (resolved by ${i.who})` : ""}: ${cut(i.text)}`).join("\n")}\n${link(t.id)}`).join("\n\n")}${more ? `\n\nAnd ${more} more: ${link()}` : ""}`;
  return { subject, html, text: `${subject}:\n\n${plain}\n\nTurn off comment emails: ${unsubscribe}`, unsubscribe };
}
