import { Hono } from "hono";
import type { Env } from "@/lib/env";
import { createDbClient } from "@/lib/db/client";
import { requireAdminAuth } from "@/api/middleware/adminAuth";
import { isUuid, parseJsonBody } from "@/lib/http";
import { isIsoDateString, pageResult, parsePageParams } from "@/lib/pagination";
import {
  broadcastRateLimit,
  csvMoney,
  parseBroadcast,
  parseExportKind,
  toCsv,
  type ExportKind,
} from "@/lib/adminControl";
import { writeAdminAudit } from "@/lib/audit";
import { dispatchOutbox } from "@/lib/outbox";

// Mounted at both /api/admin (Beta contract) and /admin (existing admin app):
//   GET  /api/admin/audit?limit=&cursor=
//   POST /api/admin/broadcast { title, body }
//   GET  /api/admin/export/:kind.csv   kind = users|topups|withdrawals|tickets
export const adminControlRoute = new Hono<{ Bindings: Env }>();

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
  if (k && !(k.length === 2 && isIsoDateString(k[0]) && isUuid(k[1] as string))) {
    return c.json({ error: "invalid_cursor" }, 400);
  }
  const sql = createDbClient(c.env);
  const rows = await sql<
    {
      id: string;
      admin_id: string | null;
      action: string;
      entity_type: string;
      entity_id: string | null;
      metadata: Record<string, unknown>;
      created_at: Date;
    }[]
  >`
    select id, admin_id, action, entity_type, entity_id, metadata, created_at
    from admin_audit_log
    ${k ? sql`where (created_at, id) < (${k[0] as string}::timestamptz, ${k[1] as string}::uuid)` : sql``}
    order by created_at desc, id desc
    limit ${page.limit + 1}
    -- cache-bust: now()
  `;
  const { page: pageRows, nextCursor } = pageResult(rows, page.limit, (r) => [
    new Date(r.created_at).toISOString(),
    r.id,
  ]);
  return c.json({
    entries: pageRows.map((r) => ({
      id: r.id,
      adminId: r.admin_id,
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
 * Fan-out is one batched INSERT..SELECT plus one outbox INSERT..SELECT.
 * Rate limit is persisted (admin_broadcasts): 1 per 5 minutes, 6 per rolling
 * hour, serialized by an advisory lock; excess is
 * 429 { error: "broadcast_rate_limited", retryAfterSeconds }.
 * Audit-logged. Title <= 100 chars, body <= 2000 chars.
 */
adminControlRoute.post("/broadcast", requireAdminAuth(), async (c) => {
  const body = await parseJsonBody<Record<string, unknown>>(c.req);
  if (!body) return c.json({ error: "invalid_json" }, 400);
  const parsed = parseBroadcast(body);
  if (!parsed.ok) return c.json({ error: parsed.error }, 400);
  const { title, body: text } = parsed.value;
  const sql = createDbClient(c.env);
  const result = await sql.begin(async (tx) => {
    // Serialize broadcasts so concurrent admins can't both pass the rate check.
    await tx`select pg_advisory_xact_lock(hashtext('admin_broadcast'))`;
    const recent = await tx<{ created_at: Date }[]>`
      select created_at from admin_broadcasts
      where created_at > now() - interval '1 hour'
      order by created_at desc limit 20
    `;
    const limit = broadcastRateLimit(
      recent.map((r) => new Date(r.created_at).getTime()),
      Date.now(),
    );
    if (!limit.allowed) {
      return {
        error: "broadcast_rate_limited" as const,
        status: 429 as const,
        retryAfterSeconds: limit.retryAfterSeconds,
      };
    }
    const [broadcast] = await tx<{ id: string }[]>`
      insert into admin_broadcasts (admin_id, title, body)
      values (${c.var.admin.sub}, ${title}, ${text})
      returning id
    `;
    if (!broadcast) throw new Error("broadcast insert failed");
    const [counts] = await tx<{ total: string; recipients: string }[]>`
      with inserted as (
        insert into notifications (user_id, type, title, body, metadata, status)
        select u.telegram_id, 'announcement', ${title}, ${text},
               jsonb_build_object('broadcastId', ${broadcast.id}::text),
               case when coalesce(p.marketing, false) then 'pending' else 'skipped' end
        from users u
        left join notification_preferences p on p.user_id = u.telegram_id
        returning id, status
      ), queued as (
        insert into outbox_events (type, payload)
        select 'send_notification',
               jsonb_build_object('type', 'send_notification', 'notificationId', id::text)
        from inserted where status = 'pending'
        returning id
      )
      select count(*) as total,
             count(*) filter (where status = 'pending') as recipients
      from inserted
    `;
    const totalUsers = Number(counts?.total ?? 0);
    const recipients = Number(counts?.recipients ?? 0);
    await tx`
      update admin_broadcasts set recipients = ${recipients}, total_users = ${totalUsers}
      where id = ${broadcast.id}
    `;
    await writeAdminAudit(tx, {
      adminId: c.var.admin.sub,
      action: "admin.broadcast",
      entityType: "broadcast",
      entityId: broadcast.id,
      metadata: { title, recipients, totalUsers, skipped: totalUsers - recipients },
    });
    return { broadcastId: broadcast.id, recipients, totalUsers, skipped: totalUsers - recipients };
  });
  if ("error" in result) {
    return c.json(
      { error: result.error, retryAfterSeconds: result.retryAfterSeconds },
      result.status,
    );
  }
  // Best-effort first delivery batch; the reconciler drains the rest.
  await dispatchOutbox(sql, c.env, 50).catch((err) => console.error("outbox dispatch", err));
  return c.json(result);
});

// ---------------------------------------------------------------- CSV exports

const EXPORT_BATCH_SIZE = 1000;
const EXPORT_ROW_CAP = 10_000;

interface ExportSpec {
  headers: string[];
  // One keyset page, newest first. `cursor` is [createdAtIso, id] or null.
  fetchPage: (
    sql: ReturnType<typeof createDbClient>,
    cursor: [string, string] | null,
    limit: number,
  ) => Promise<{ rows: unknown[][]; lastKey: [string, string] | null }>;
}

const EXPORTS: Record<ExportKind, ExportSpec> = {
  users: {
    headers: [
      "telegram_id", "username", "first_name", "last_name", "language_code",
      "kyc_status", "referral_code", "banned", "banned_at", "ban_reason",
      "balance_usd", "tickets_count", "created_at",
    ],
    fetchPage: async (sql, cursor, limit) => {
      const rows = await sql<
        {
          telegram_id: string; username: string | null; first_name: string | null;
          last_name: string | null; language_code: string | null; kyc_status: string;
          referral_code: string | null; banned_at: Date | null; ban_reason: string | null;
          balance_usd: string; tickets_count: string; created_at: Date;
        }[]
      >`
        select u.telegram_id, u.username, u.first_name, u.last_name, u.language_code,
               u.kyc_status, u.referral_code, u.banned_at, u.ban_reason, u.created_at,
               coalesce((select sum(amount_usd) from wallet_transactions w
                 where w.user_id = u.telegram_id), 0) as balance_usd,
               (select count(*) from tickets t where t.user_id = u.telegram_id) as tickets_count
        from users u
        ${cursor ? sql`where (u.created_at, u.telegram_id) < (${cursor[0]}::timestamptz, ${cursor[1]}::bigint)` : sql``}
        order by u.created_at desc, u.telegram_id desc
        limit ${limit}
        -- cache-bust: now()
      `;
      const last = rows[rows.length - 1];
      return {
        rows: rows.map((r) => [
          r.telegram_id, r.username, r.first_name, r.last_name, r.language_code,
          r.kyc_status, r.referral_code, r.banned_at !== null,
          r.banned_at ? new Date(r.banned_at).toISOString() : null, r.ban_reason,
          csvMoney(r.balance_usd), Number(r.tickets_count),
          new Date(r.created_at).toISOString(),
        ]),
        lastKey: last ? [new Date(last.created_at).toISOString(), String(last.telegram_id)] : null,
      };
    },
  },
  topups: {
    headers: [
      "id", "user_id", "username", "method", "manual_method", "status", "currency",
      "amount_usd", "requested_amount", "amount_rial", "locked_rate_toman_per_usd",
      "quoted_amount_usd", "receipt_reference", "receipt_url", "reviewed_by",
      "reviewed_at", "review_note", "created_at", "confirmed_at",
    ],
    fetchPage: async (sql, cursor, limit) => {
      const rows = await sql<
        {
          id: string; user_id: string; username: string | null; method: string;
          manual_method: string | null; status: string; currency: string;
          amount_usd: string | null; requested_amount: string | null;
          amount_rial: string | null; locked_rate_toman_per_usd: string | null;
          quoted_amount_usd: string | null; reference_note: string | null;
          receipt_url: string | null; reviewed_by: string | null;
          reviewed_at: Date | null; review_note: string | null;
          created_at: Date; confirmed_at: Date | null;
        }[]
      >`
        select t.id, t.user_id, u.username, t.method, t.manual_method, t.status,
               t.currency, t.amount_usd, t.requested_amount, t.amount_rial,
               t.locked_rate_toman_per_usd, t.quoted_amount_usd, t.reference_note,
               t.receipt_url, t.reviewed_by, t.reviewed_at, t.review_note,
               t.created_at, t.confirmed_at
        from wallet_topup_requests t
        join users u on u.telegram_id = t.user_id
        ${cursor ? sql`where (t.created_at, t.id) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : sql``}
        order by t.created_at desc, t.id desc
        limit ${limit}
        -- cache-bust: now()
      `;
      const last = rows[rows.length - 1];
      return {
        rows: rows.map((r) => [
          r.id, r.user_id, r.username, r.method, r.manual_method, r.status,
          r.currency ?? "USD", csvMoney(r.amount_usd),
          r.requested_amount ? Number(r.requested_amount) : null,
          r.amount_rial ? Number(r.amount_rial) : null,
          r.locked_rate_toman_per_usd ? Number(r.locked_rate_toman_per_usd) : null,
          csvMoney(r.quoted_amount_usd), r.reference_note, r.receipt_url,
          r.reviewed_by,
          r.reviewed_at ? new Date(r.reviewed_at).toISOString() : null,
          r.review_note, new Date(r.created_at).toISOString(),
          r.confirmed_at ? new Date(r.confirmed_at).toISOString() : null,
        ]),
        lastKey: last ? [new Date(last.created_at).toISOString(), last.id] : null,
      };
    },
  },
  withdrawals: {
    headers: [
      "id", "user_id", "username", "amount_usd", "currency", "amount_rial",
      "locked_rate_toman_per_usd", "usd_held", "method", "destination", "note",
      "status", "reviewed_by", "reviewed_at", "review_note", "created_at",
    ],
    fetchPage: async (sql, cursor, limit) => {
      const rows = await sql<
        {
          id: string; user_id: string; username: string | null; amount_usd: string;
          currency: string; amount_rial: string | null;
          locked_rate_toman_per_usd: string | null; usd_held: string | null;
          method: string; destination: string; note: string | null; status: string;
          reviewed_by: string | null; reviewed_at: Date | null;
          review_note: string | null; created_at: Date;
        }[]
      >`
        select w.id, w.user_id, u.username, w.amount_usd, w.currency, w.amount_rial,
               w.locked_rate_toman_per_usd, w.usd_held, w.method, w.destination,
               w.note, w.status, w.reviewed_by, w.reviewed_at, w.review_note, w.created_at
        from withdrawal_requests w
        join users u on u.telegram_id = w.user_id
        ${cursor ? sql`where (w.created_at, w.id) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : sql``}
        order by w.created_at desc, w.id desc
        limit ${limit}
        -- cache-bust: now()
      `;
      const last = rows[rows.length - 1];
      return {
        rows: rows.map((r) => [
          r.id, r.user_id, r.username, csvMoney(r.amount_usd), r.currency ?? "USD",
          r.amount_rial ? Number(r.amount_rial) : null,
          r.locked_rate_toman_per_usd ? Number(r.locked_rate_toman_per_usd) : null,
          csvMoney(r.usd_held ?? r.amount_usd), r.method, r.destination, r.note,
          r.status, r.reviewed_by,
          r.reviewed_at ? new Date(r.reviewed_at).toISOString() : null,
          r.review_note, new Date(r.created_at).toISOString(),
        ]),
        lastKey: last ? [new Date(last.created_at).toISOString(), last.id] : null,
      };
    },
  },
  tickets: {
    headers: ["id", "item_id", "item_title", "user_id", "username", "ticket_number", "created_at"],
    fetchPage: async (sql, cursor, limit) => {
      const rows = await sql<
        {
          id: string; item_id: string; item_title: string; user_id: string;
          username: string | null; ticket_number: number; created_at: Date;
        }[]
      >`
        select t.id, t.item_id, i.title as item_title, t.user_id, u.username,
               t.ticket_number, t.created_at
        from tickets t
        join items i on i.id = t.item_id
        join users u on u.telegram_id = t.user_id
        ${cursor ? sql`where (t.created_at, t.id) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : sql``}
        order by t.created_at desc, t.id desc
        limit ${limit}
        -- cache-bust: now()
      `;
      const last = rows[rows.length - 1];
      return {
        rows: rows.map((r) => [
          r.id, r.item_id, r.item_title, r.user_id, r.username, r.ticket_number,
          new Date(r.created_at).toISOString(),
        ]),
        lastKey: last ? [new Date(last.created_at).toISOString(), last.id] : null,
      };
    },
  },
};

/**
 * GET /api/admin/export/:kind.csv — kind in users|topups|withdrawals|tickets.
 * text/csv attachment, header row, RFC 4180 escaping + spreadsheet-formula
 * guard. Newest first, fetched internally in keyset batches of 1000 and
 * capped at 10,000 rows (X-Export-Truncated: true + X-Export-Row-Cap headers
 * when capped). No KYC document data, password hashes, session tokens, or
 * provider charge IDs; withdrawal destinations are included (admin queue
 * parity). Every export is audit-logged.
 */
adminControlRoute.get("/export/:file", requireAdminAuth(), async (c) => {
  const kind = parseExportKind(c.req.param("file"));
  if (!kind) return c.json({ error: "invalid_export_kind" }, 400);
  const spec = EXPORTS[kind];
  const sql = createDbClient(c.env);
  await sql.begin(async (tx) => {
    await writeAdminAudit(tx, {
      adminId: c.var.admin.sub,
      action: "admin.export",
      entityType: "export",
      entityId: kind,
      metadata: { kind, rowCap: EXPORT_ROW_CAP },
    });
  });
  const allRows: unknown[][] = [];
  let cursor: [string, string] | null = null;
  let truncated = false;
  while (allRows.length <= EXPORT_ROW_CAP) {
    const want = Math.min(EXPORT_BATCH_SIZE, EXPORT_ROW_CAP + 1 - allRows.length);
    const { rows, lastKey } = await spec.fetchPage(sql, cursor, want);
    allRows.push(...rows);
    if (rows.length < want || !lastKey) break;
    cursor = lastKey;
  }
  if (allRows.length > EXPORT_ROW_CAP) {
    truncated = true;
    allRows.length = EXPORT_ROW_CAP;
  }
  return c.body(toCsv(spec.headers, allRows), 200, {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": `attachment; filename="${kind}.csv"`,
    "Cache-Control": "no-store",
    "X-Export-Row-Cap": String(EXPORT_ROW_CAP),
    ...(truncated ? { "X-Export-Truncated": "true" } : {}),
  });
});
