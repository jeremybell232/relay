// Invite emails, through Resend (https://resend.com) when it's set up: RESEND_API_KEY,
// and INVITE_FROM, an address on a domain verified there ("relay <invites@example.com>").
// Without them nothing is sent, and the sharing dialogs give the invite link to copy.
export const canEmail = () => !!(process.env.RESEND_API_KEY && process.env.INVITE_FROM);

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export async function sendInviteEmail(to: string, { from, what, role, link }: { from: string; what: string; role: string; link: string }): Promise<boolean> {
  if (!canEmail()) return false;
  const subject = `${from} invited you to ${what} on relay`;
  const html = `<div style="font:14px/1.5 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#1e1e1e;max-width:440px">
<p><strong>${esc(from)}</strong> invited you to <strong>${esc(what)}</strong> on relay, where you ${esc(role)}.</p>
<p><a href="${esc(link)}" style="display:inline-block;padding:8px 14px;border-radius:6px;background:#1e1e1e;color:#fff;text-decoration:none">Open invite</a></p>
<p style="color:#8f8f8f;font-size:12px">Sign in or sign up with ${esc(to)} to accept it.</p></div>`;
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: process.env.INVITE_FROM, to: [to], subject, html, text: `${subject}: ${link}` }),
    });
    if (!res.ok) console.error("invite email failed", res.status, await res.text().catch(() => ""));
    return res.ok;
  } catch (e) {
    console.error("invite email failed", e);
    return false;
  }
}

// Any email, through Resend. `unsubscribe`: a link that turns these emails off, shown in
// mail apps' own Unsubscribe button (one click: they POST to it).
export async function sendEmail(to: string, { subject, html, text, unsubscribe }: { subject: string; html: string; text: string; unsubscribe?: string }): Promise<boolean> {
  if (!canEmail()) return false;
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: process.env.INVITE_FROM,
        to: [to],
        subject,
        html,
        text,
        ...(unsubscribe ? { headers: { "List-Unsubscribe": `<${unsubscribe}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } } : {}),
      }),
    });
    if (!res.ok) console.error("email failed", res.status, await res.text().catch(() => ""));
    return res.ok;
  } catch (e) {
    console.error("email failed", e);
    return false;
  }
}
