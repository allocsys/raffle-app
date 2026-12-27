import { Hono } from "hono";
import type { Env } from "@/lib/env";
import { createDbClient } from "@/lib/db/client";
import { readinessLimiter } from "@/lib/auth/rateLimit";
import { rateLimit } from "@/api/middleware/rateLimit";

export const healthRoute = new Hono<{ Bindings: Env }>();

const startedAt = Date.now();

/**
 * GET /readyz (also /api/health) — readiness detail, no auth, no secrets/PII:
 * { status: "ok"|"degraded", uptimeSeconds, checks: { database: "ok"|"error",
 *   webhookSecretConfigured: boolean, pendingOutbox: number|null,
 *   pendingNotifications: number|null, latestMigration: string|null },
 *   outbox: { pending, processing, failed, oldestPendingAgeSeconds } | null }
 * `outbox` (item 7) is additive: queue depth by status plus the age of the
 * oldest pending job (null when nothing is pending) for alerting.
 * 200 when the database answers, 503 otherwise. /healthz stays a plain "ok"
 * liveness probe for Render.
 */
healthRoute.get(
  "/",
  // Item 6: generous per-IP bound (300/min) — external keep-alive pingers
  // and Render checks stay welcome, DB-probing floods do not.
  rateLimit({ scope: "readiness", limiter: readinessLimiter, key: "ip" }),
  async (c) => {
  const checks: Record<string, unknown> = {
    database: "error",
    webhookSecretConfigured: Boolean(c.env.TELEGRAM_WEBHOOK_SECRET),
    pendingOutbox: null,
    pendingNotifications: null,
    latestMigration: null,
  };
  let outbox: {
    pending: number;
    processing: number;
    failed: number;
    oldestPendingAgeSeconds: number | null;
  } | null = null;
  let ok = false;
  try {
    const sql = createDbClient(c.env);
    const [row] = await sql<
      {
        pending_outbox: string;
        processing_outbox: string;
        failed_outbox: string;
        oldest_pending_age_seconds: string | null;
        pending_notifications: string;
        latest_migration: string | null;
      }[]
    >`
      select
        (select count(*) from outbox_events where status = 'pending') as pending_outbox,
        (select count(*) from outbox_events where status = 'processing') as processing_outbox,
        (select count(*) from outbox_events where status = 'failed') as failed_outbox,
        (select extract(epoch from now() - min(created_at))
           from outbox_events where status = 'pending') as oldest_pending_age_seconds,
        (select count(*) from notifications where status = 'pending') as pending_notifications,
        (select max(filename) from schema_migrations) as latest_migration
    `;
    checks.database = "ok";
    checks.pendingOutbox = Number(row?.pending_outbox ?? 0);
    checks.pendingNotifications = Number(row?.pending_notifications ?? 0);
    checks.latestMigration = row?.latest_migration ?? null;
    outbox = {
      pending: Number(row?.pending_outbox ?? 0),
      processing: Number(row?.processing_outbox ?? 0),
      failed: Number(row?.failed_outbox ?? 0),
      oldestPendingAgeSeconds:
        row?.oldest_pending_age_seconds == null
          ? null
          : Math.max(0, Math.floor(Number(row.oldest_pending_age_seconds))),
    };
    ok = true;
  } catch (err) {
    console.error("readiness check failed", err instanceof Error ? err.message : "unknown");
  }
  return c.json(
    {
      status: ok ? "ok" : "degraded",
      uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
      checks,
      outbox,
    },
    ok ? 200 : 503,
  );
  },
);
