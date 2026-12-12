// A throwaway Postgres (PGlite, in-process) with stand-ins for the parts of Supabase
// the migration uses (auth.users, auth.uid(), realtime.messages, storage.buckets),
// then relay's migrations applied as they are.
import { PGlite } from "@electric-sql/pglite";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MIGRATIONS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../supabase/migrations");

const SUPABASE_STUBS = `
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
create schema auth; create schema realtime; create schema storage;
create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}', last_sign_in_at timestamptz);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create table realtime.messages (topic text, extension text, payload jsonb);
create function realtime.topic() returns text language sql stable as $$ select current_setting('realtime.topic', true) $$;
alter table realtime.messages enable row level security;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
grant usage on schema public, auth, realtime to authenticated, anon;
`;

export async function freshDb() {
  const pg = new PGlite();
  await pg.exec(SUPABASE_STUBS);
  for (const f of (await fs.readdir(MIGRATIONS)).sort()) await pg.exec(await fs.readFile(path.join(MIGRATIONS, f), "utf8"));
  await pg.exec("grant select, insert, update, delete on all tables in schema public to authenticated; grant select, insert on realtime.messages to authenticated;");
  // Serialised transactions, like row locks would make them.
  let chain = Promise.resolve();
  const db = {
    pg,
    tx(fn) {
      const run = chain.then(() => pg.transaction((t) => fn((sql, params) => t.query(sql, params).then((r) => r.rows))));
      chain = run.catch(() => {});
      return run;
    },
    q: (sql, params) => pg.query(sql, params).then((r) => r.rows),
    // Runs queries as a signed-in user, with row-level security applying.
    async as(userId, fn) {
      return pg.transaction(async (t) => {
        await t.query(`set local role authenticated`);
        await t.query(`select set_config('request.jwt.claim.sub', $1, true)`, [userId]);
        return fn((sql, params) => t.query(sql, params).then((r) => r.rows), t);
      });
    },
  };
  return db;
}

export async function addUser(db, email) {
  const [{ id }] = await db.q("insert into auth.users (id, email) values (gen_random_uuid(), $1) returning id", [email]);
  return id;
}
