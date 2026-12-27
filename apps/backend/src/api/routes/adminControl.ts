import { Hono } from "hono";
import { gzipSync } from "node:zlib";
import { cleanupOverview, expandSections, runCleanup } from "@/lib/dbCleanup";
import { createBackup, restoreBackup, RestoreError } from "@/lib/backup";
import { verifyPassword } from "@/lib/auth/password";
import { BACKUP_LIMIT } from "@/lib/auth/rateLimit";
import { rateLimit } from "@/api/middleware/rateLimit";
import type { AppEnv } from "@/lib/appEnv";
import { db, type DbClient } from "@/lib/db/client";
import { requireAdminAuth } from "@/api/middleware/adminAuth";
import { isUuid, isValidIdempotencyKey } from "@/lib/http";
import { EMPTY_BODY_SCHEMA, parseSchemaBody } from "@/lib/schema";
import { cursorTimestamp, isCursorTimestamp, pageResult, parsePageParams } from "@/lib/pagination";
import { notificationExpiresAt } from "@/lib/notificationStaleness";
import {
  createCsvExportStream,
  csvMoney,
  parseBroadcast,
  parseExportKind,
  type ExportKind,
} from "@/lib/adminControl";
import { runBroadcast } from "@/lib/broadcast";
import { auditActor, writeAdminAudit } from "@/lib/audit";
import { dispatchOutboxSoon } from "@/lib/outbox";

// Mounted at both /api/admin (Beta contract) and /admin (existing admin app):
//   GET  /api/admin/audit?limit=&cursor=
//   POST /api/admin/broadcast { title, body }   (Idempotency-Key supported)
//   GET  /api/admin/outbox?status=failed&limit=&cursor=   (DLQ view)
//   POST /api/admin/outbox/:id/requeue
//   GET  /api/admin/export/:kind.csv   kind = users|topups|withdrawals|tickets
export const adminControlRoute = new Hono<AppEnv>();

/**
 * GET /api/admin/audit?limit=&cursor= (default 50, max 200)
 * Newest first, stable keyset cursor on (created_at, id).
 * -> { entries: [{ id, adminId, action, targetType, targetId, details, createdAt }],
 *      nextCursor }
 * adminId/targetType/targetId are null when the log row has none (e.g. system
 * entries); details is the stored metadata object; createdAt is epoch ms.
 */
adminControlRoute.get("/audit", requireAdminAuth(), async (c) => {
  const page = parsePageParams((k) => c.req.query(k), 50, 200);
  if (!page) return c.json({ error: "invalid_pagination" }, 400);
  const k = page.cursor;
  if (k && !(k.length === 2 && isCursorTimestamp(k[0]) && isUuid(k[1] as string))) {
    return c.json({ error: "invalid_cursor" }, 400);
  }
  const sql = db(c);
  const rows = await sql<
    {
      id: string;
      admin_id: string | null;
      actor_type: string | null;
      actor_id: string | null;
      actor_name: string | null;
      action: string;
      entity_type: string;
      entity_id: string | null;
      metadata: Record<string, unknown>;
      created_at: Date;
      cursor_ts: string;
    }[]
  >`
    select id, admin_id, actor_type, actor_id, actor_name, action, entity_type, entity_id, metadata, created_at,
           to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_ts
    from admin_audit_log
    ${k ? sql`where (created_at, id) < (${k[0] as string}::timestamptz, ${k[1] as string}::uuid)` : sql``}
    order by created_at desc, id desc
    limit ${page.limit + 1}
  `;
  const { page: pageRows, nextCursor } = pageResult(rows, page.limit, (r) => [
    cursorTimestamp(r, r.created_at),
    r.id,
  ]);
  return c.json({
    entries: pageRows.map((r) => ({
      id: r.id,
      adminId: r.admin_id,
      actorType: r.actor_type,
      actorId: r.actor_id,
      actorName: r.actor_name,
      action: r.action,
      targetType: r.entity_type,
      targetId: r.entity_id,
      details: r.metadata ?? {},
      createdAt: new Date(r.created_at).getTime(),
    })),
    nextCursor,
  });
});

/**
 * POST /api/admin/broadcast { title, body } -> { recipients, totalUsers, skipped, broadcastId }
 * Announcement notification to every user. Category mapping: 'announcement'
 * is a marketing-category notification, so Telegram delivery only goes to
 * users with marketing preference on (default off); everyone else still gets
 * the in-app record with status 'skipped' (existing notifier semantics, and
 * delivery re-checks prefs at send time). `recipients` counts the
 * Telegram-deliverable users; totalUsers counts all notification records.
 * Fan-out is chunked (~5k users/transaction by telegram_id keyset range,
 * lib/broadcast.ts): each chunk is an INSERT..SELECT plus an outbox
 * INSERT..SELECT, atomically advancing a persisted cursor + counts, so a
 * failed chunk rolls back whole and an Idempotency-Key retry resumes
 * exactly there (per-user broadcastId dedupe index prevents duplicates).
 * Rate limit is persisted (admin_broadcasts), checked when the broadcast
 * is created (first chunk): 1 per 5 minutes, 6 per rolling
 * hour, serialized by an advisory lock; excess is
 * 429 { error: "broadcast_rate_limited", retryAfterSeconds }.
 * Audit-logged. Title <= 100 chars, body <= 2000 chars.
 * Idempotency-Key header (optional, 8-128 chars): persisted on the broadcast
 * row (migration 0015); replaying a completed broadcast returns the original
 * counts with idempotentReplay: true and does NOT re-fan-out or consume rate
 * limit; replaying an incomplete one resumes it (resumed: true).
 */
adminControlRoute.post("/broadcast", requireAdminAuth(), async (c) => {
  const parsedBody = await parseSchemaBody(c.req, {
    title: { type: "string", error: "invalid_title" },
    body: { type: "string", error: "invalid_body" },
    idempotencyKey: { type: "string", nullable: true, error: "invalid_idempotency_key" },
  });
  if (!parsedBody.ok) return c.json({ error: parsedBody.error, field: parsedBody.field }, 400);
  const body = parsedBody.body;
  const parsed = parseBroadcast(body);
  if (!parsed.ok) return c.json({ error: parsed.error }, 400);
  const { title, body: text } = parsed.value;
  const idempotencyKey =
    c.req.header("Idempotency-Key") ??
    (body.idempotencyKey as string | null | undefined) ??
    undefined;
  if (idempotencyKey !== undefined && !isValidIdempotencyKey(idempotencyKey)) {
    return c.json({ error: "invalid_idempotency_key" }, 400);
  }
  const sql = db(c);
  const result = await runBroadcast(sql, {
    adminId: c.var.admin.sub,
    title,
    body: text,
    idempotencyKey: idempotencyKey ?? null,
  });
  if ("error" in result) {
    // Item 6: same 429 contract as every other limiter (Retry-After header
    // + retryAfterSeconds); historical error code kept for Beta.
    c.header("Retry-After", String(Math.max(1, Math.ceil(result.retryAfterSeconds))));
    return c.json(
      {
        error: result.error,
        retryAfterSeconds: result.retryAfterSeconds,
        message: `Too many requests. Retry after ${result.retryAfterSeconds} seconds.`,
      },
      result.status,
    );
  }
  // Best-effort first delivery batch; the reconciler drains the rest.
  // An idempotent replay enqueued nothing, so there is nothing to dispatch.
  if (!result.idempotentReplay) dispatchOutboxSoon(sql, c.env);
  return c.json(result);
});

// ---------------------------------------------------------------- Outbox DLQ

const OUTBOX_STATUSES = ["pending", "processing", "failed", "sent"] as const;

/**
 * GET /api/admin/outbox?status=failed&limit=&cursor= (default status=failed,
 * limit 50, max 200) — dead-letter / queue inspection view, newest first,
 * keyset cursor on (created_at, id).
 * -> { entries: [{ id, type, payload, dedupeKey, priority, status, attempts,
 *      lastError, availableAt, claimedAt, createdAt, sentAt }], nextCursor }
 * Times are epoch ms (claimedAt/sentAt null when unset).
 */
adminControlRoute.get("/outbox", requireAdminAuth(), async (c) => {
  const status = c.req.query("status") ?? "failed";
  if (!(OUTBOX_STATUSES as readonly string[]).includes(status)) {
    return c.json({ error: "invalid_status" }, 400);
  }
  const page = parsePageParams((k) => c.req.query(k), 50, 200);
  if (!page) return c.json({ error: "invalid_pagination" }, 400);
  const k = page.cursor;
  if (k && !(k.length === 2 && isCursorTimestamp(k[0]) && isUuid(k[1] as string))) {
    return c.json({ error: "invalid_cursor" }, 400);
  }
  const sql = db(c);
  const rows = await sql<
    {
      id: string;
      type: string;
      payload: Record<string, unknown>;
      dedupe_key: string | null;
      priority: number;
      status: string;
      attempts: number;
      last_error: string | null;
      available_at: Date;
      claimed_at: Date | null;
      created_at: Date;
      sent_at: Date | null;
      cursor_ts: string;
    }[]
  >`
    select id, type, payload, dedupe_key, priority, status, attempts, last_error,
           available_at, claimed_at, created_at, sent_at,
           to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_ts
    from outbox_events
    where status = ${status}
    ${k ? sql`and (created_at, id) < (${k[0] as string}::timestamptz, ${k[1] as string}::uuid)` : sql``}
    order by created_at desc, id desc
    limit ${page.limit + 1}
  `;
  const { page: pageRows, nextCursor } = pageResult(rows, page.limit, (r) => [
    cursorTimestamp(r, r.created_at),
    r.id,
  ]);
  return c.json({
    entries: pageRows.map((r) => ({
      id: r.id,
      type: r.type,
      payload: r.payload ?? {},
      dedupeKey: r.dedupe_key,
      priority: r.priority,
      status: r.status,
      attempts: r.attempts,
      lastError: r.last_error,
      availableAt: new Date(r.available_at).getTime(),
      claimedAt: r.claimed_at ? new Date(r.claimed_at).getTime() : null,
      createdAt: new Date(r.created_at).getTime(),
      sentAt: r.sent_at ? new Date(r.sent_at).getTime() : null,
    })),
    nextCursor,
  });
});

/**
 * POST /api/admin/outbox/:id/requeue — reset a terminally failed job to
 * pending with attempts=0, due immediately, claim cleared; audit-logged in
 * the same transaction. A failed send_notification job also resets its
 * notification failed -> pending (attempts=0), otherwise the redelivery
 * would no-op on the failed notification. 404 unknown id, 409 not failed.
 * -> { id, status: "pending", attempts: 0 }
 */
adminControlRoute.post("/outbox/:id/requeue", requireAdminAuth(), async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "invalid_outbox_id" }, 400);
  const parsedBody = await parseSchemaBody(c.req, EMPTY_BODY_SCHEMA, { allowEmpty: true });
  if (!parsedBody.ok) return c.json({ error: parsedBody.error, field: parsedBody.field }, 400);
  const sql = db(c);
  const result = await sql.begin(async (tx) => {
    const [job] = await tx<
      { id: string; type: string; payload: Record<string, unknown>; status: string }[]
    >`
      select id, type, payload, status from outbox_events where id = ${id} for update
    `;
    if (!job) return { error: "outbox_not_found" as const, httpStatus: 404 as const };
    if (job.status !== "failed") {
      return {
        error: "outbox_not_failed" as const,
        httpStatus: 409 as const,
        jobStatus: job.status,
      };
    }
    await tx`
      update outbox_events
      set status = 'pending', attempts = 0, available_at = now(),
          claimed_at = null, claim_token = null
      where id = ${id} and status = 'failed'
    `;
    let notificationReset = false;
    const notificationId = job.payload?.notificationId;
    if (
      job.type === "send_notification" &&
      typeof notificationId === "string" &&
      isUuid(notificationId)
    ) {
      // Item 24: an explicit admin requeue overrides staleness -- the
      // expiry is extended by the type's TTL from now, otherwise the
      // redelivery would immediately skip as stale.
      const [failed] = await tx<{ type: string }[]>`
        select type from notifications where id = ${notificationId} and status = 'failed'
      `;
      if (failed) {
        const reset = await tx`
          update notifications
          set status = 'pending', attempts = 0, sending_since = null,
              expires_at = ${notificationExpiresAt(failed.type)}
          where id = ${notificationId} and status = 'failed'
        `;
        notificationReset = reset.count > 0;
      }
    }
    await writeAdminAudit(tx, {
      adminId: c.var.admin.sub,
      action: "admin.outbox_requeue",
      entityType: "outbox_event",
      entityId: id,
      metadata: { type: job.type, notificationReset },
    });
    return { id, status: "pending" as const, attempts: 0 };
  });
  if ("error" in result) {
    return c.json(
      { error: result.error, ...("jobStatus" in result ? { status: result.jobStatus } : {}) },
      result.httpStatus,
    );
  }
  dispatchOutboxSoon(sql, c.env);
  return c.json(result);
});

// ---------------------------------------------------------------- CSV exports

const EXPORT_BATCH_SIZE = 1000;
const EXPORT_ROW_CAP = 10_000;

interface ExportSpec {
  headers: string[];
  // Base table for the capped truncation probe (fetchPage joins are FK 1:1).
  countTable: "users" | "wallet_topup_requests" | "withdrawal_requests" | "tickets";
  // One keyset page, newest first. `cursor` is the last emitted row's id
  // (telegram_id for users, uuid otherwise) or null. The keyset condition
  // looks the cursor row's created_at up in SQL rather than round-tripping
  // a timestamp through JS/postgres.js, which truncates to milliseconds
  // and would skip rows sharing the boundary timestamp.
  fetchPage: (
    sql: DbClient,
    cursor: string | null,
    limit: number,
  ) => Promise<{ rows: unknown[][]; lastKey: string | null }>;
}

const EXPORTS: Record<ExportKind, ExportSpec> = {
  users: {
    countTable: "users",
    headers: [
      "telegram_id",
      "username",
      "first_name",
      "last_name",
      "language_code",
      "kyc_status",
      "referral_code",
      "banned",
      "banned_at",
      "ban_reason",
      "balance_usd",
      "tickets_count",
      "created_at",
    ],
    fetchPage: async (sql, cursor, limit) => {
      const rows = await sql<
        {
          telegram_id: string;
          username: string | null;
          first_name: string | null;
          last_name: string | null;
          language_code: string | null;
          kyc_status: string;
          referral_code: string | null;
          banned_at: Date | null;
          ban_reason: string | null;
          balance_usd: string;
          tickets_count: string;
          created_at: Date;
        }[]
      >`
        with page as (
          select telegram_id, username, first_name, last_name, language_code,
                 kyc_status, referral_code, banned_at, ban_reason, created_at
          from users
          ${cursor ? sql`where (created_at, telegram_id) < (select created_at, telegram_id from users where telegram_id = ${cursor}::bigint)` : sql``}
          order by created_at desc, telegram_id desc
          limit ${limit}
        )
        select u.telegram_id, u.username, u.first_name, u.last_name, u.language_code,
               u.kyc_status, u.referral_code, u.banned_at, u.ban_reason, u.created_at,
               coalesce(bal.balance_usd, 0) as balance_usd,
               coalesce(tc.tickets_count, 0) as tickets_count
        from page u
        left join lateral (
          select sum(amount_usd) as balance_usd
          from wallet_transactions w where w.user_id = u.telegram_id
        ) bal on true
        left join lateral (
          select count(*) as tickets_count
          from tickets t where t.user_id = u.telegram_id
        ) tc on true
        order by u.created_at desc, u.telegram_id desc
      `;
      const last = rows[rows.length - 1];
      return {
        rows: rows.map((r) => [
          r.telegram_id,
          r.username,
          r.first_name,
          r.last_name,
          r.language_code,
          r.kyc_status,
          r.referral_code,
          r.banned_at !== null,
          r.banned_at ? new Date(r.banned_at).toISOString() : null,
          r.ban_reason,
          csvMoney(r.balance_usd),
          Number(r.tickets_count),
          new Date(r.created_at).toISOString(),
        ]),
        lastKey: last ? String(last.telegram_id) : null,
      };
    },
  },
  topups: {
    countTable: "wallet_topup_requests",
    headers: [
      "id",
      "user_id",
      "username",
      "method",
      "manual_method",
      "status",
      "currency",
      "amount_usd",
      "requested_amount",
      "amount_rial",
      "locked_rate_toman_per_usd",
      "quoted_amount_usd",
      "receipt_reference",
      "receipt_url",
      "reviewed_by",
      "reviewed_at",
      "review_note",
      "created_at",
      "confirmed_at",
    ],
    fetchPage: async (sql, cursor, limit) => {
      const rows = await sql<
        {
          id: string;
          user_id: string;
          username: string | null;
          method: string;
          manual_method: string | null;
          status: string;
          currency: string;
          amount_usd: string | null;
          requested_amount: string | null;
          amount_rial: string | null;
          locked_rate_toman_per_usd: string | null;
          quoted_amount_usd: string | null;
          reference_note: string | null;
          receipt_url: string | null;
          reviewed_by: string | null;
          reviewed_at: Date | null;
          review_note: string | null;
          created_at: Date;
          confirmed_at: Date | null;
        }[]
      >`
        select t.id, t.user_id, u.username, t.method, t.manual_method, t.status,
               t.currency, t.amount_usd, t.requested_amount, t.amount_rial,
               t.locked_rate_toman_per_usd, t.quoted_amount_usd, t.reference_note,
               t.receipt_url, t.reviewed_by, t.reviewed_at, t.review_note,
               t.created_at, t.confirmed_at
        from wallet_topup_requests t
        join users u on u.telegram_id = t.user_id
        ${cursor ? sql`where (t.created_at, t.id) < (select created_at, id from wallet_topup_requests where id = ${cursor}::uuid)` : sql``}
        order by t.created_at desc, t.id desc
        limit ${limit}
      `;
      const last = rows[rows.length - 1];
      return {
        rows: rows.map((r) => [
          r.id,
          r.user_id,
          r.username,
          r.method,
          r.manual_method,
          r.status,
          r.currency ?? "USD",
          csvMoney(r.amount_usd),
          r.requested_amount ? Number(r.requested_amount) : null,
          r.amount_rial ? Number(r.amount_rial) : null,
          r.locked_rate_toman_per_usd ? Number(r.locked_rate_toman_per_usd) : null,
          csvMoney(r.quoted_amount_usd),
          r.reference_note,
          r.receipt_url,
          r.reviewed_by,
          r.reviewed_at ? new Date(r.reviewed_at).toISOString() : null,
          r.review_note,
          new Date(r.created_at).toISOString(),
          r.confirmed_at ? new Date(r.confirmed_at).toISOString() : null,
        ]),
        lastKey: last ? last.id : null,
      };
    },
  },
  withdrawals: {
    countTable: "withdrawal_requests",
    headers: [
      "id",
      "user_id",
      "username",
      "amount_usd",
      "currency",
      "amount_rial",
      "locked_rate_toman_per_usd",
      "usd_held",
      "method",
      "destination",
      "note",
      "status",
      "reviewed_by",
      "reviewed_at",
      "review_note",
      "created_at",
    ],
    fetchPage: async (sql, cursor, limit) => {
      const rows = await sql<
        {
          id: string;
          user_id: string;
          username: string | null;
          amount_usd: string;
          currency: string;
          amount_rial: string | null;
          locked_rate_toman_per_usd: string | null;
          usd_held: string | null;
          method: string;
          destination: string;
          note: string | null;
          status: string;
          reviewed_by: string | null;
          reviewed_at: Date | null;
          review_note: string | null;
          created_at: Date;
        }[]
      >`
        select w.id, w.user_id, u.username, w.amount_usd, w.currency, w.amount_rial,
               w.locked_rate_toman_per_usd, w.usd_held, w.method, w.destination,
               w.note, w.status, w.reviewed_by, w.reviewed_at, w.review_note, w.created_at
        from withdrawal_requests w
        join users u on u.telegram_id = w.user_id
        ${cursor ? sql`where (w.created_at, w.id) < (select created_at, id from withdrawal_requests where id = ${cursor}::uuid)` : sql``}
        order by w.created_at desc, w.id desc
        limit ${limit}
      `;
      const last = rows[rows.length - 1];
      return {
        rows: rows.map((r) => [
          r.id,
          r.user_id,
          r.username,
          csvMoney(r.amount_usd),
          r.currency ?? "USD",
          r.amount_rial ? Number(r.amount_rial) : null,
          r.locked_rate_toman_per_usd ? Number(r.locked_rate_toman_per_usd) : null,
          csvMoney(r.usd_held ?? r.amount_usd),
          r.method,
          r.destination,
          r.note,
          r.status,
          r.reviewed_by,
          r.reviewed_at ? new Date(r.reviewed_at).toISOString() : null,
          r.review_note,
          new Date(r.created_at).toISOString(),
        ]),
        lastKey: last ? last.id : null,
      };
    },
  },
  tickets: {
    countTable: "tickets",
    headers: ["id", "item_id", "item_title", "user_id", "username", "ticket_number", "created_at"],
    fetchPage: async (sql, cursor, limit) => {
      const rows = await sql<
        {
          id: string;
          item_id: string;
          item_title: string;
          user_id: string;
          username: string | null;
          ticket_number: number;
          created_at: Date;
        }[]
      >`
        select t.id, t.item_id, i.title as item_title, t.user_id, u.username,
               t.ticket_number, t.created_at
        from tickets t
        join items i on i.id = t.item_id
        join users u on u.telegram_id = t.user_id
        ${cursor ? sql`where (t.created_at, t.id) < (select created_at, id from tickets where id = ${cursor}::uuid)` : sql``}
        order by t.created_at desc, t.id desc
        limit ${limit}
      `;
      const last = rows[rows.length - 1];
      return {
        rows: rows.map((r) => [
          r.id,
          r.item_id,
          r.item_title,
          r.user_id,
          r.username,
          r.ticket_number,
          new Date(r.created_at).toISOString(),
        ]),
        lastKey: last ? last.id : null,
      };
    },
  },
};

/**
 * GET /api/admin/export/:kind.csv — kind in users|topups|withdrawals|tickets.
 * text/csv attachment, header row, RFC 4180 escaping + spreadsheet-formula
 * guard. Newest first, streamed in keyset batches of 1000 (item 12: the
 * body is a ReadableStream, one page in memory at a time) and capped at
 * 10,000 rows (X-Export-Truncated: true + X-Export-Row-Cap headers when
 * capped; truncation is decided by a capped count probe before streaming
 * because headers precede the body). No KYC document data, password hashes,
 * session tokens, or provider charge IDs; withdrawal destinations are
 * included (admin queue parity). Every export is audit-logged before the
 * first byte streams.
 */
adminControlRoute.get("/export/:file", requireAdminAuth(), async (c) => {
  const kind = parseExportKind(c.req.param("file"));
  if (!kind) return c.json({ error: "invalid_export_kind" }, 400);
  const spec = EXPORTS[kind];
  const sql = db(c);
  await sql.begin(async (tx) => {
    await writeAdminAudit(tx, {
      ...auditActor(c.var.principal),
      action: "admin.export",
      entityType: "export",
      entityId: kind,
      metadata: { kind, rowCap: EXPORT_ROW_CAP },
    });
  });
  const [probe] = await sql<{ n: string }[]>`
    select count(*) as n from (
      select 1 from ${sql(spec.countTable)} limit ${EXPORT_ROW_CAP + 1}
    ) capped
  `;
  const truncated = Number(probe?.n ?? 0) > EXPORT_ROW_CAP;
  const stream = createCsvExportStream({
    headers: spec.headers,
    rowCap: EXPORT_ROW_CAP,
    batchSize: EXPORT_BATCH_SIZE,
    fetchPage: (cursor, limit) => spec.fetchPage(sql, cursor, limit),
  });
  return c.body(stream, 200, {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": `attachment; filename="${kind}.csv"`,
    "Cache-Control": "no-store",
    "X-Export-Row-Cap": String(EXPORT_ROW_CAP),
    ...(truncated ? { "X-Export-Truncated": "true" } : {}),
  });
});

/** Re-check the signed-in admin's password before a database backup or restore. */
async function passwordMatches(sql: ReturnType<typeof db>, adminId: string, password: unknown) {
  if (typeof password !== "string" || password.length > 256) return false;
  const [admin] = await sql<
    { password_hash: string; password_salt: string; password_iterations: number }[]
  >`select password_hash, password_salt, password_iterations from admins where id = ${adminId}`;
  if (!admin) return false;
  return verifyPassword(password, {
    hash: admin.password_hash,
    salt: admin.password_salt,
    iterations: admin.password_iterations,
  });
}

// POST /api/admin/backup {password} -> gzipped JSON of the whole database.
// Holds password hashes and personal data: human admins only (agent tokens are
// default-denied), password re-checked, rate-limited and audited.
adminControlRoute.post(
  "/backup",
  requireAdminAuth(),
  rateLimit({ scope: "admin-backup", persisted: BACKUP_LIMIT, key: "ip" }),
  async (c) => {
    if (c.var.principal?.type !== "admin") return c.json({ error: "admin_required" }, 403);
    const parsed = await parseSchemaBody(c.req, {
      password: { type: "string", error: "invalid_password" },
    });
    if (!parsed.ok) return c.json({ error: parsed.error, field: parsed.field }, 400);
    const sql = db(c);
    const ok = await passwordMatches(sql, c.var.principal.adminId, parsed.body.password);
    // 403, not 401: a typo must not sign the admin out.
    if (!ok) return c.json({ error: "wrong_password", message: "Wrong password." }, 403);
    await writeAdminAudit(sql, {
      ...auditActor(c.var.principal),
      action: "database.backup",
      entityType: "database",
    });
    const file = gzipSync(await createBackup(sql));
    const day = new Date().toISOString().slice(0, 10);
    return c.body(new Uint8Array(file), 200, {
      "Content-Type": "application/gzip",
      "Content-Disposition": `attachment; filename="raffle-backup-${day}.json.gz"`,
    });
  },
);

// POST /api/admin/restore (multipart: file, password). Replaces a new database
// with a backup; refused once the database holds real data (lib/backup.ts).
adminControlRoute.post(
  "/restore",
  requireAdminAuth(),
  rateLimit({ scope: "admin-restore", persisted: BACKUP_LIMIT, key: "ip" }),
  async (c) => {
    if (c.var.principal?.type !== "admin") return c.json({ error: "admin_required" }, 403);
    const form = await c.req.formData().catch(() => null);
    const file = form?.get("file");
    if (!form || !file || typeof file === "string") {
      return c.json({ error: "missing_file", message: "Choose a backup file." }, 400);
    }
    const sql = db(c);
    if (!(await passwordMatches(sql, c.var.principal.adminId, form.get("password")))) {
      return c.json({ error: "wrong_password", message: "Wrong password." }, 403);
    }
    try {
      await restoreBackup(sql, Buffer.from(await file.arrayBuffer()));
    } catch (err) {
      if (!(err instanceof RestoreError)) throw err;
      return c.json({ error: "restore_refused", message: err.message }, 409);
    }
    // The acting admin may no longer exist, so the entry carries no admin id.
    await writeAdminAudit(sql, {
      adminId: null,
      actorType: "system",
      actorName: c.var.principal.username,
      action: "database.restore",
      entityType: "database",
    });
    return c.json({ restored: true });
  },
);

// GET/POST /api/admin/cleanup: wipe selected data sections (ADMIN_DB_CLEANUP=on).
adminControlRoute.get("/cleanup", requireAdminAuth(), async (c) => {
  if (c.var.principal?.type !== "admin") return c.json({ error: "admin_required" }, 403);
  if (c.env.ADMIN_DB_CLEANUP !== "on") return c.json({ enabled: false, sections: [] });
  return c.json({ enabled: true, sections: await cleanupOverview(db(c)) });
});

adminControlRoute.post(
  "/cleanup",
  requireAdminAuth(),
  rateLimit({ scope: "admin-cleanup", persisted: BACKUP_LIMIT, key: "ip" }),
  async (c) => {
    if (c.var.principal?.type !== "admin") return c.json({ error: "admin_required" }, 403);
    if (c.env.ADMIN_DB_CLEANUP !== "on") return c.json({ error: "cleanup_disabled" }, 403);
    const body = (await c.req.json().catch(() => null)) as {
      sections?: unknown;
      password?: unknown;
      confirm?: unknown;
    } | null;
    const sections = expandSections(body?.sections);
    if (!sections || body?.confirm !== "DELETE") return c.json({ error: "invalid_request" }, 400);
    const sql = db(c);
    if (!(await passwordMatches(sql, c.var.principal.adminId, body.password))) {
      return c.json({ error: "wrong_password", message: "Wrong password." }, 403);
    }
    await runCleanup(sql, sections);
    await writeAdminAudit(sql, {
      adminId: c.var.principal.adminId,
      action: "database.cleanup",
      entityType: "database",
      metadata: { sections },
    });
    return c.json({ deleted: sections });
  },
);
