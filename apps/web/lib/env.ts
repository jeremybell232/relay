// Settings provided by the Supabase integration (vercel env pull). Names vary a little
// between Supabase's older and newer key types, so accept either.
const pick = (...names: string[]) => {
  for (const n of names) if (process.env[n]) return process.env[n]!;
  return "";
};

export const env = {
  supabaseUrl: pick("NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_URL"),
  // The public key: safe in browsers (row-level security applies).
  supabaseAnonKey: pick("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "SUPABASE_ANON_KEY"),
  // Server only: bypasses row-level security.
  supabaseServiceKey: pick("SUPABASE_SECRET_KEY", "SUPABASE_SERVICE_ROLE_KEY"),
  // Postgres, for the transactions that apply ops: Supabase's transaction pooler (6543),
  // which many short-lived server instances can share. The session pooler
  // (POSTGRES_URL_NON_POOLING, 5432) allows only 15 clients in all; a few warm
  // instances with a small pool each used them up and every request failed. Nothing
  // here needs session state, and lib/db.ts sets prepare: false as this pooler needs.
  postgresUrl: pick("POSTGRES_URL", "DATABASE_URL", "POSTGRES_URL_NON_POOLING"),
};

// Optional, together: the Google OAuth client. With them, "Continue with Google" signs
// in through relay (app/api/auth/google), so Google's page names relayhandoff.design
// rather than the Supabase address. Without them it uses Supabase's Google sign-in.
export const googleClientId = pick("GOOGLE_CLIENT_ID", "NEXT_PUBLIC_GOOGLE_CLIENT_ID");
export const googleClientSecret = pick("GOOGLE_CLIENT_SECRET");

export function requireEnv() {
  const missing = Object.entries(env).filter(([, v]) => !v).map(([k]) => k);
  if (missing.length) throw new Error(`Missing settings: ${missing.join(", ")}. Run \`vercel env pull\` in apps/web.`);
}
