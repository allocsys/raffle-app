import postgres from "postgres";
import type { Env } from "@/lib/env";

// One `postgres.js` client per request, against the Hyperdrive connection string (plan.md Tech
// Stack — Database: Hyperdrive pools + caches queries in front of managed Postgres; Postgres
// chosen over D1 for full transactional guarantees around wallet balances and ticket purchases).
// `max: 5` matches Workers' request-scoped lifetime — no point holding a large pool open per
// isolate when Hyperdrive already pools at the edge.
export function createDbClient(env: Env) {
  return postgres(env.HYPERDRIVE.connectionString, {
    max: 5,
    fetch_types: false, // Hyperdrive caches query results; type introspection queries defeat that cache.
  });
}

export type DbClient = ReturnType<typeof createDbClient>;
