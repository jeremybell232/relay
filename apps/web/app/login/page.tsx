import { LoginForm } from "./login-form";
import { env } from "@/lib/env";

export default async function Login({ searchParams }: { searchParams: Promise<{ next?: string; error?: string }> }) {
  const { next, error } = await searchParams;
  return (
    <main className="shell" style={{ maxWidth: 400 }}>
      <h1>Sign in to relay</h1>
      <LoginForm url={env.supabaseUrl} anonKey={env.supabaseAnonKey} next={next?.startsWith("/") ? next : "/projects"} />
      {error && <p className="error">{error}</p>}
    </main>
  );
}
