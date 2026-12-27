import postgres from "postgres";
import type { MiddlewareHandler } from "hono";
import type { Env } from "@/lib/env";
import type { AppEnv } from "@/lib/appEnv";

// One shared pool for the Node process (Render). Callers still call
// createDbClient(env) per request; they all get the same pool.
//
// Item 10 pool/timeout tuning. The app is a single small Render instance
// against a small Postgres: a pool of ~5 (DB_POOL_MAX, clamped 1..20) leaves
// headroom for the migration runner / admin sessions instead of letting one
// process monopolise connections, and every wait is bounded so a stuck
// query/lock/transaction fails visibly instead of hanging a request (and a
// pool slot) forever:
//  - connect_timeout 10s, idle_timeout 30s (postgres.js, seconds)
//  - statement_timeout 30s: per-statement, not per-transaction. Normal money
//    transactions are many small statements and unaffected. The one place a
//    single statement can legitimately run long is the draw/refund fan-out
//    on a huge item, so executeDraw raises it per-transaction
//    (SET LOCAL statement_timeout, queues/consumer.ts) rather than weakening
//    the global bound.
//  - lock_timeout 5s: row-lock waits (user-then-item order) fail fast; the
//    outbox/reconciler retries draws, clients retry writes with their
//    idempotency key. A lock wait beyond 5s means something is wedged.
//  - idle_in_transaction_session_timeout 30s: a transaction left idle (bug,
//    crashed handler) is rolled back by Postgres, releasing its locks.
export const DEFAULT_POOL_MAX = 5;
export const POOL_CONNECT_TIMEOUT_SECONDS = 10;
export const POOL_IDLE_TIMEOUT_SECONDS = 30;
export const STATEMENT_TIMEOUT_MS = 30_000;
export const LOCK_TIMEOUT_MS = 5_000;
export const IDLE_IN_TRANSACTION_TIMEOUT_MS = 30_000;

/** Parse DB_POOL_MAX: default 5, integer clamped to 1..20, garbage -> default. */
export function parsePoolMax(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") return DEFAULT_POOL_MAX;
  const n = Number(raw);
  if (!Number.isInteger(n)) return DEFAULT_POOL_MAX;
  return Math.min(20, Math.max(1, n));
}

let pool: ReturnType<typeof postgres> | null = null;

export function createDbClient(env: Env) {
  if (!pool) {
    pool = postgres(env.DATABASE_URL, {
      max: parsePoolMax(env.DB_POOL_MAX),
      connect_timeout: POOL_CONNECT_TIMEOUT_SECONDS,
      idle_timeout: POOL_IDLE_TIMEOUT_SECONDS,
      connection: {
        statement_timeout: STATEMENT_TIMEOUT_MS,
        lock_timeout: LOCK_TIMEOUT_MS,
        idle_in_transaction_session_timeout: IDLE_IN_TRANSACTION_TIMEOUT_MS,
      },
    });
  }
  return pool;
}

export type DbClient = ReturnType<typeof createDbClient>;

/**
 * Graceful-shutdown drain (item 10, server.ts SIGTERM/SIGINT): close the
 * pool, waiting up to `timeoutSeconds` for in-flight queries to finish
 * before postgres.js force-closes their sockets. Safe to call when no pool
 * was ever created; a later createDbClient would build a fresh pool.
 */
export async function closeDbClient(timeoutSeconds = 5): Promise<void> {
  const current = pool;
  pool = null;
  if (current) await current.end({ timeout: timeoutSeconds });
}

// --- Item 27: request-context DB helper --------------------------------------
// Route/middleware code used to repeat `createDbClient(c.env)` at ~73 call
// sites. db(c) is the one spelling: it returns the client bound to the
// request context by dbContext() (index.ts), falling back to
// createDbClient(c.env) when a sub-app is mounted/tested standalone. All
// paths return the same shared pool; money-path semantics are unchanged.
// Non-request code (bot, queues, server) keeps calling createDbClient(env).
export function dbContext(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    c.set("db", createDbClient(c.env));
    await next();
  };
}

/** Structural param so route helpers with narrowed fake contexts can use it. */
export function db(c: { env: Env; var: { db?: DbClient; [key: string]: unknown } }): DbClient {
  return c.var.db ?? createDbClient(c.env);
}
