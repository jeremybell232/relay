import { redirect } from "next/navigation";
import { supabaseForUser } from "@/lib/supabase/server";
import { cliParams } from "./params";
import { answer } from "./actions";

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

// Opened by `relay login`: lets the relay CLI on this computer act as you.
export default async function CliLogin({ searchParams }: Props) {
  const q = await searchParams;
  const p = cliParams(q);
  if (!p)
    return (
      <main className="shell" style={{ maxWidth: 440 }}>
        <h1>That link isn't complete</h1>
        <p className="muted">Run <code>relay login</code> again from your terminal.</p>
      </main>
    );
  const { data } = await (await supabaseForUser()).auth.getUser();
  if (!data.user) {
    const here = `/cli/login?${new URLSearchParams({ port: String(p.port), state: p.state, challenge: p.challenge, name: p.name })}`;
    redirect(`/login?next=${encodeURIComponent(here)}`);
  }
  return (
    <main className="shell" style={{ maxWidth: 440 }}>
      <h1>Sign in the relay CLI?</h1>
      <div className="card">
        <p style={{ marginTop: 0 }}>
          The relay command line on <strong>{p.name}</strong> will be able to add snapshots to, and edit, the projects you can
          edit as <strong>{data.user.email}</strong>.
        </p>
        <p className="muted">Only continue if you just ran <code>relay login</code>.</p>
        <form action={answer} className="row">
          {Object.entries({ port: String(p.port), state: p.state, challenge: p.challenge, name: p.name }).map(([k, v]) => (
            <input key={k} type="hidden" name={k} value={v} />
          ))}
          <button name="allow" value="1">Sign in</button>
          <button name="allow" value="0" className="secondary">Cancel</button>
        </form>
      </div>
    </main>
  );
}
