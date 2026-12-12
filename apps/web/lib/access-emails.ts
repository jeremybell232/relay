// Emails about asking for access to a file (packages/server/src/access-requests.js).
import { esc, sendEmail } from "@/lib/email";

const email = (subject: string, body: string, button: string, link: string, foot: string) => ({
  subject,
  text: `${subject}: ${link}`,
  html: `<div style="font:14px/1.5 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#1e1e1e;max-width:440px">
<p>${body}</p>
<p><a href="${esc(link)}" style="display:inline-block;padding:8px 14px;border-radius:6px;background:#1e1e1e;color:#fff;text-decoration:none">${button}</a></p>
<p style="color:#8f8f8f;font-size:12px">${foot}</p></div>`,
});

export const emailRequest = (r: { file: string; name: string; email: string; to: { email: string }[] }, link: string) =>
  Promise.all(
    r.to.map((p) =>
      sendEmail(p.email, email(`${r.name} wants access to ${r.file}`, `<strong>${esc(r.name)}</strong> (${esc(r.email)}) is asking for access to <strong>${esc(r.file)}</strong> on relay.`, "Review request", link, "You can give them access or decline. If you don't know them, you can ignore this.")),
    ),
  );

export const emailGranted = (r: { file: string; email: string; by: string }, link: string) =>
  sendEmail(r.email, email(`${r.by} gave you access to ${r.file}`, `<strong>${esc(r.by)}</strong> gave you access to <strong>${esc(r.file)}</strong> on relay. You can view, comment on and edit it.`, "Open file", link, "You're getting this because you asked for access."));
