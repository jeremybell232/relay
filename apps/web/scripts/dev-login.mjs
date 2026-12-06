// Development helper: prints a one-time sign-in link for <email> on <origin>,
// creating the user if needed, without sending an email. Needs the service
// key, so it only works for people who can already administer the project.
//   node --env-file=.env.local scripts/dev-login.mjs test@example.com http://localhost:3100
import { createClient } from "@supabase/supabase-js";

const [email, origin = "http://localhost:3100", next = "/projects"] = process.argv.slice(2);
if (!email) throw new Error("usage: dev-login.mjs <email> [origin] [next]");
const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
const admin = createClient(url, key, { auth: { persistSession: false } });

// A new address comes back as a "signup" link; verify it with the type it was issued as.
const { data, error } = await admin.auth.admin.generateLink({ type: "magiclink", email });
if (error) throw error;
const { hashed_token, verification_type } = data.properties;
const q = new URLSearchParams({ token_hash: hashed_token, type: verification_type || "magiclink", next });
console.log(`${origin}/auth/callback?${q}`);
