import { Hono } from "hono";
import type { Env } from "@/lib/env";
import { createDbClient } from "@/lib/db/client";

export const healthRoute = new Hono<{ Bindings: Env }>();

const startedAt = Date.now();

/**
 * GET /readyz (also /api/health) — readiness detail, no auth, no secrets/PII:
 * { status: "ok"|"degraded", uptimeSeconds, checks: { database: "ok"|"error",
 *   webhookSecretConfigured: boolean, pendingOutbox: number|null,
 *   pendingNotifications: number|null, latestMigration: string|null } }
 * 200 when the database answers, 503 otherwise. /healthz stays a plain "ok"
 * liveness probe for Render.
 */
healthRoute.get("/", async (c) => {
  const checks: Record<string, unknown> = {
    database: "error",
    webhookSecretConfigured: Boolean(c.env.TELEGRAM_WEBHOOK_SECRET),
    pendingOutbox: null,
    pendingNotifications: null,
    latestMigration: null,
  };
  let ok = false;
  try {
    const sql = createDbClient(c.env);
    const [row] = await sql<
      { pending_outbox: string; pending_notifications: string; latest_migration: string | null }[]
    >`
      select
        (select count(*) from outbox_events where status = 'pending') as pending_outbox,
        (select count(*) from notifications where status = 'pending') as pending_notifications,
        (select max(filename) from schema_migrations) as latest_migration
    `;
    checks.database = "ok";
    checks.pendingOutbox = Number(row?.pending_outbox ?? 0);
    checks.pendingNotifications = Number(row?.pending_notifications ?? 0);
    checks.latestMigration = row?.latest_migration ?? null;
    ok = true;
  } catch (err) {
    console.error("readiness check failed", err instanceof Error ? err.message : "unknown");
  }
  return c.json(
    {
      status: ok ? "ok" : "degraded",
      uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
      checks,
    },
    ok ? 200 : 503,
  );
});
