import { Hono, type Context } from "hono";
import type { AppEnv } from "@/lib/appEnv";
import { db } from "@/lib/db/client";
import { readinessLimiter } from "@/lib/auth/rateLimit";
import { rateLimit } from "@/api/middleware/rateLimit";
import { verifyAdminToken } from "@/lib/auth/adminJwt";
import { logger } from "@/lib/logger";

export const healthRoute = new Hono<AppEnv>();

const startedAt = Date.now();

interface ReadinessProbe {
  databaseOk: boolean;
  checks: Record<string, unknown>;
  outbox: {
    pending: number;
    processing: number;
    failed: number;
    oldestPendingAgeSeconds: number | null;
  } | null;
}

// Item 15: the DB probe result is cached briefly so readiness floods /
// keep-alive pingers cannot turn into a DB query per hit (rate limit also
// applies). 5s staleness is fine for alerting on outbox age/failed counts.
const PROBE_CACHE_MS = 5_000;
let cachedProbe: { at: number; probe: ReadinessProbe } | null = null;

/** Test helper. */
export function resetReadinessCache(): void {
  cachedProbe = null;
}

async function probe(c: Context<AppEnv>): Promise<ReadinessProbe> {
  if (cachedProbe && Date.now() - cachedProbe.at < PROBE_CACHE_MS) return cachedProbe.probe;
  const checks: Record<string, unknown> = {
    database: "error",
    webhookSecretConfigured: Boolean(c.env.TELEGRAM_WEBHOOK_SECRET),
    pendingOutbox: null,
    pendingNotifications: null,
    latestMigration: null,
  };
  let outbox: ReadinessProbe["outbox"] = null;
  let databaseOk = false;
  try {
    const sql = db(c);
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
    databaseOk = true;
  } catch (err) {
    logger.error("readiness_check_failed", {
      requestId: c.var.requestId,
      err: err instanceof Error ? err.message : "unknown",
    });
  }
  const result = { databaseOk, checks, outbox };
  cachedProbe = { at: Date.now(), probe: result };
  return result;
}

async function timingSafeEqual(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const va = new Uint8Array(ha);
  const vb = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < va.length; i++) diff |= va[i]! ^ vb[i]!;
  return diff === 0;
}

/** Detail is auth-gated: X-Internal-Token (INTERNAL_HEALTH_TOKEN) or an
 * enabled admin's Bearer JWT. ?detail=1 alone never unlocks it. */
async function detailAuthorized(c: Context<AppEnv>): Promise<boolean> {
  const internal = c.req.header("X-Internal-Token");
  if (internal && c.env.INTERNAL_HEALTH_TOKEN) {
    if (await timingSafeEqual(internal, c.env.INTERNAL_HEALTH_TOKEN)) return true;
  }
  const header = c.req.header("Authorization");
  const token = header?.startsWith("Bearer ") ? header.slice(7) : null;
  if (!token) return false;
  const payload = await verifyAdminToken(token, c.env.ADMIN_JWT_SECRET);
  if (!payload) return false;
  try {
    const sql = db(c);
    const [admin] = await sql<{ is_enabled: boolean }[]>`
      select is_enabled from admins where id = ${payload.sub}
    `;
    return Boolean(admin?.is_enabled);
  } catch {
    return false;
  }
}

/**
 * GET /readyz (also /api/health) — item 15/21 readiness.
 * Public (no auth): minimal { status, requestId } only — queue depths,
 * migration names and config flags are operational detail and no longer
 * public. With admin JWT or X-Internal-Token (optionally ?detail=1):
 * { status, requestId, uptimeSeconds, checks, outbox } where outbox carries
 * pending/processing/failed + oldestPendingAgeSeconds for alerting.
 * Ready (200) requires the database AND a configured webhook secret
 * (item 21); otherwise 503 degraded. /healthz stays the plain liveness
 * probe Render health-checks, so a missing webhook secret cannot brick
 * deploys — it only fails readiness/alerts.
 */
healthRoute.get(
  "/",
  rateLimit({ scope: "readiness", limiter: readinessLimiter, key: "ip" }),
  async (c) => {
    const result = await probe(c);
    const ok = result.databaseOk && Boolean(c.env.TELEGRAM_WEBHOOK_SECRET);
    const status = ok ? "ok" : "degraded";
    if (!(await detailAuthorized(c))) {
      return c.json({ status, requestId: c.var.requestId }, ok ? 200 : 503);
    }
    return c.json(
      {
        status,
        requestId: c.var.requestId,
        uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
        checks: result.checks,
        outbox: result.outbox,
      },
      ok ? 200 : 503,
    );
  },
);
