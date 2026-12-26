import postgres from "postgres";
import type { Env } from "@/lib/env";

// One shared pool for the Node process (Render). Callers still call
// createDbClient(env) per request; they all get the same pool.
let pool: ReturnType<typeof postgres> | null = null;

export function createDbClient(env: Env) {
  if (!pool) {
    pool = postgres(env.DATABASE_URL, { max: 10 });
  }
  return pool;
}

export type DbClient = ReturnType<typeof createDbClient>;
