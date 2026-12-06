// Applies supabase/migrations/*.sql in order, once each, to the database in
// POSTGRES_URL_NON_POOLING (or POSTGRES_URL). Run: npm run migrate
// (reads .env.local via --env-file-if-exists).
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import postgres from "postgres";

const dir = fileURLToPath(new URL("../../../supabase/migrations/", import.meta.url));
const url = process.env.POSTGRES_URL_NON_POOLING || process.env.POSTGRES_URL;
if (!url) throw new Error("POSTGRES_URL_NON_POOLING is not set (run `vercel env pull` first)");

const sql = postgres(url, { ssl: "require", max: 1, onnotice: () => {} });
try {
  await sql`create schema if not exists relay_meta`;
  await sql`create table if not exists relay_meta.migrations (name text primary key, applied_at timestamptz not null default now())`;
  const done = new Set((await sql`select name from relay_meta.migrations`).map((r) => r.name));
  const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
  for (const name of files) {
    if (done.has(name)) { console.log(`skip  ${name}`); continue; }
    await sql.begin(async (tx) => {
      await tx.unsafe(readFileSync(dir + name, "utf8"));
      await tx`insert into relay_meta.migrations (name) values (${name})`;
    });
    console.log(`apply ${name}`);
  }
} finally {
  await sql.end();
}
