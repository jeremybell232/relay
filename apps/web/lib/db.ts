import postgres from "postgres";
import { env } from "@/lib/env";

// One small pool per server instance. Used for the transactions that apply ops (see
// packages/server/src/cloud-project.js); everything else goes through Supabase's API.
let sql: ReturnType<typeof postgres> | null = null;
const client = () => (sql ??= postgres(env.postgresUrl, { max: 5, prepare: false, idle_timeout: 20 }));

export const db = {
  tx<T>(fn: (q: (text: string, params?: unknown[]) => Promise<any[]>) => Promise<T>): Promise<T> {
    return client().begin((t) => fn((text, params = []) => t.unsafe(text, params as any[]) as unknown as Promise<any[]>)) as Promise<T>;
  },
  q: (text: string, params: unknown[] = []) => client().unsafe(text, params as any[]) as unknown as Promise<any[]>,
};
