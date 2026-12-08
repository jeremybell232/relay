import { redirect } from "next/navigation";
import { supabaseForUser } from "@/lib/supabase/server";
import { db } from "@/lib/db";
import { inviteByToken } from "@relay/server/sharing.js";
import { InviteAnswer } from "./invite-answer";

export const metadata = { title: "Invite · relay" };

const ROLE_TEXT: Record<string, string> = { owner: "as an owner", admin: "as an admin", editor: "with edit access", commenter: "with view access" };

// The link in an invite: sign in (or up) with the address it was sent to, then accept.
export default async function Invite({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const inv = await inviteByToken(db.q, token);
  const box = (body: React.ReactNode) => (
    <main className="shell invite" style={{ maxWidth: 420, paddingTop: 96 }}>
      {body}
    </main>
  );
  if (!inv || inv.declined_at)
    return box(
      <>
        <h1>This invite isn't open any more</h1>
        <p className="muted">It may have been taken back, or a newer invite replaced it. Ask whoever invited you to send it again.</p>
        <a href="/projects">Go to your projects</a>
      </>,
    );
  const supabase = await supabaseForUser();
  const { data: auth } = await supabase.auth.getUser();
  const where = inv.project_id ? `/p/${inv.project_id}` : `/projects?team=${inv.org_id}`;
  if (!auth.user) redirect(`/login?next=${encodeURIComponent(`/invite/${token}`)}`);
  if (inv.accepted_at) redirect(where);
  const what = inv.project_id ? inv.file : `the ${inv.team} team`;
  const mine = String(auth.user.email || "").toLowerCase() === inv.email.toLowerCase();
  return box(
    <>
      <p className="invite-from">{inv.invited_by || "Someone"} invited you</p>
      <h1>
        Join {inv.project_id ? <>“{what}”</> : what}
      </h1>
      <p className="muted">
        {inv.project_id ? <>A file in the {inv.team} team, </> : null}
        {ROLE_TEXT[inv.role]}.
      </p>
      {mine ? (
        <InviteAnswer inviteId={inv.id} where={where} />
      ) : (
        <div className="card" style={{ marginTop: 20 }}>
          <p style={{ margin: 0 }}>
            This invite was sent to <strong>{inv.email}</strong>, but you're signed in as <strong>{auth.user.email}</strong>.
          </p>
          <p className="muted" style={{ marginBottom: 0 }}>
            Sign out, then sign in or sign up with {inv.email} to accept it.
          </p>
        </div>
      )}
    </>,
  );
}
