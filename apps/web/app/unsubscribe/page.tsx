import { validUnsubscribe } from "@/lib/comment-emails";
import { Unsubscribe } from "./unsubscribe";

export const metadata = { title: "Comment emails · relay", robots: { index: false, follow: false } };

// From the link in a comment email: turn those emails off (a button, so link checkers
// that open every link in an email don't do it for you), or back on.
export default async function Page({ searchParams }: { searchParams: Promise<{ u?: string; t?: string }> }) {
  const { u = "", t = "" } = await searchParams;
  const ok = /^[0-9a-f-]{36}$/.test(u) && validUnsubscribe(u, t);
  return (
    <main className="unsub">
      {ok ? <Unsubscribe u={u} t={t} /> : <p>This link doesn't work. Open the newest comment email and try its link again.</p>}
    </main>
  );
}
