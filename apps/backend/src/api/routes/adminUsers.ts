import { Hono } from "hono";
import type { AppEnv } from "@/lib/appEnv";
import { db, type DbClient } from "@/lib/db/client";
import { requireAdminAuth } from "@/api/middleware/adminAuth";
import { escapeLike } from "@/lib/discovery";
import { cursorTimestamp, isCursorTimestamp, pageResult, parsePageParams } from "@/lib/pagination";
import { isValidIdempotencyKey } from "@/lib/http";
import { parseSchemaBody } from "@/lib/schema";
import {
  adjustmentIdempotencyKey,
  applyAdjustment,
  parseAdjustBalance,
  parseBan,
} from "@/lib/adminControl";
import { writeAdminAudit } from "@/lib/audit";
import { dispatchOutboxSoon, enqueueNotification } from "@/lib/outbox";

export const adminUsersRoute = new Hono<AppEnv>();

interface AdminUserRow {
  telegram_id: string;
  username: string | null;
  first_name: string | null;
  last_name: string | null;
  language_code: string | null;
  kyc_status: string;
  referral_code: string | null;
  banned_at: Date | null;
  ban_reason: string | null;
  created_at: Date;
  balance_usd: string;
  tickets_count: string;
  referred_count: string;
  cursor_ts?: string;
}

type Sql = DbClient;
// Balance/ticket/referral aggregates as LATERAL joins (item 13) over the
// covering ledger index — balance is always ledger-derived at read time,
// never cached. Callers page/filter users FIRST (see list route) so the
// laterals only run for rows actually returned.
const userColumns = (sql: Sql) => sql`
  u.telegram_id, u.username, u.first_name, u.last_name, u.language_code,
  u.kyc_status, u.referral_code, u.banned_at, u.ban_reason, u.created_at,
  coalesce(bal.balance_usd, 0) as balance_usd,
  coalesce(tc.tickets_count, 0) as tickets_count,
  coalesce(rc.referred_count, 0) as referred_count
`;
const userAggregates = (sql: Sql) => sql`
  left join lateral (
    select sum(amount_usd) as balance_usd
    from wallet_transactions w where w.user_id = u.telegram_id
  ) bal on true
  left join lateral (
    select count(*) as tickets_count from tickets t where t.user_id = u.telegram_id
  ) tc on true
  left join lateral (
    select count(*) as referred_count from referrals r where r.referrer_id = u.telegram_id
  ) rc on true
`;

function toAdminUser(r: AdminUserRow) {
  // Operational fields only: no withdrawal destinations, receipt references,
  // KYC document data, or referred_by linkage in list/detail responses.
  return {
    telegramId: r.telegram_id,
    username: r.username,
    firstName: r.first_name,
    lastName: r.last_name,
    languageCode: r.language_code,
    kycStatus: r.kyc_status,
    referralCode: r.referral_code,
    // Admin-only ban state (migration 0014); never exposed on user-facing routes.
    banned: r.banned_at !== null,
    bannedAt: r.banned_at ? new Date(r.banned_at).getTime() : null,
    banReason: r.ban_reason,
    balanceUsd: Number(r.balance_usd),
    ticketsCount: Number(r.tickets_count),
    referredCount: Number(r.referred_count),
    createdAt: new Date(r.created_at).getTime(),
  };
}

/**
 * GET /api/admin/users?q=&kycStatus=&limit=&cursor=
 * Search by username/first/last name (substring, case-insensitive) or exact
 * Telegram ID when q is all digits. Newest first, cursor paginated.
 */
adminUsersRoute.get("/", requireAdminAuth(), async (c) => {
  const q = c.req.query("q")?.trim() ?? "";
  if (q.length > 100) return c.json({ error: "invalid_query" }, 400);
  const kycStatus = c.req.query("kycStatus");
  if (kycStatus && !["none", "pending", "verified", "rejected"].includes(kycStatus)) {
    return c.json({ error: "invalid_kyc_status" }, 400);
  }
  const page = parsePageParams((k) => c.req.query(k), 50, 200);
  if (!page) return c.json({ error: "invalid_pagination" }, 400);
  const k = page.cursor;
  if (k && !(k.length === 2 && isCursorTimestamp(k[0]) && typeof k[1] === "string")) {
    return c.json({ error: "invalid_cursor" }, 400);
  }
  const sql = db(c);
  const pattern = q ? `%${escapeLike(q)}%` : null;
  const exactId = /^\d{1,19}$/.test(q) ? q : null;
  const rows = await sql<AdminUserRow[]>`
    with page as (
      select telegram_id, username, first_name, last_name, language_code,
             kyc_status, referral_code, banned_at, ban_reason, created_at
      from users u
      where true
        ${kycStatus ? sql`and u.kyc_status = ${kycStatus}` : sql``}
        ${
          pattern
            ? sql`and (u.username ilike ${pattern} escape '\\'
                  or u.first_name ilike ${pattern} escape '\\'
                  or u.last_name ilike ${pattern} escape '\\'
                  ${exactId ? sql`or u.telegram_id = ${exactId}::bigint` : sql``})`
            : sql``
        }
        ${k ? sql`and (u.created_at, u.telegram_id) < (${k[0] as string}::timestamptz, ${k[1] as string}::bigint)` : sql``}
      order by u.created_at desc, u.telegram_id desc
      limit ${page.limit + 1}
    )
    select ${userColumns(sql)},
           to_char(u.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_ts
    from page u
    ${userAggregates(sql)}
    order by u.created_at desc, u.telegram_id desc
  `;
  const { page: pageRows, nextCursor } = pageResult(rows, page.limit, (r) => [
    cursorTimestamp(r, r.created_at),
    String(r.telegram_id),
  ]);
  return c.json({ users: pageRows.map(toAdminUser), nextCursor });
});

/**
 * GET /api/admin/users/:telegramId — one user plus activity counts
 * (top-ups/withdrawals by status, wins, referral earnings). No destinations,
 * receipt references, or KYC document fields.
 */
adminUsersRoute.get("/:telegramId", requireAdminAuth(), async (c) => {
  const id = c.req.param("telegramId");
  if (!/^\d{1,19}$/.test(id)) return c.json({ error: "invalid_id" }, 400);
  const sql = db(c);
  const [row] = await sql<(AdminUserRow & Record<string, string>)[]>`
    select ${userColumns(sql)},
      coalesce(tu.pending_topups, 0) as pending_topups,
      coalesce(tu.confirmed_topups, 0) as confirmed_topups,
      coalesce(wd.pending_withdrawals, 0) as pending_withdrawals,
      coalesce(wd.paid_withdrawals, 0) as paid_withdrawals,
      coalesce(dw.wins, 0) as wins,
      coalesce(led.referral_earned_usd, 0) as referral_earned_usd,
      coalesce(led.ticket_spend_usd, 0) as ticket_spend_usd
    from users u
    ${userAggregates(sql)}
    left join lateral (
      select count(*) filter (where status = 'pending') as pending_topups,
             count(*) filter (where status = 'confirmed') as confirmed_topups
      from wallet_topup_requests where user_id = u.telegram_id
    ) tu on true
    left join lateral (
      select count(*) filter (where status = 'pending') as pending_withdrawals,
             count(*) filter (where status = 'paid') as paid_withdrawals
      from withdrawal_requests where user_id = u.telegram_id
    ) wd on true
    left join lateral (
      select count(*) as wins from draws where winner_user_id = u.telegram_id
    ) dw on true
    left join lateral (
      select coalesce(sum(amount_usd) filter (where type = 'referral_bonus'), 0)
               as referral_earned_usd,
             coalesce(-sum(amount_usd) filter (where type = 'ticket_purchase'), 0)
               as ticket_spend_usd
      from wallet_transactions where user_id = u.telegram_id
    ) led on true
    where u.telegram_id = ${id}::bigint
  `;
  if (!row) return c.json({ error: "not_found" }, 404);
  const extra = row;
  const num = (key: string) => Number(extra?.[key] ?? 0);
  return c.json({
    user: {
      ...toAdminUser(row),
      pendingTopups: num("pending_topups"),
      confirmedTopups: num("confirmed_topups"),
      pendingWithdrawals: num("pending_withdrawals"),
      paidWithdrawals: num("paid_withdrawals"),
      wins: num("wins"),
      referralEarnedUsd: num("referral_earned_usd"),
      ticketSpendUsd: num("ticket_spend_usd"),
    },
  });
});

/**
 * POST /api/admin/users/:id/adjust-balance { amountUsd, reason }
 * Header: Idempotency-Key (required, 8-128 chars).
 * :id is the Telegram ID, consistent with GET /api/admin/users/:telegramId.
 * Signed cent amount; a debit never takes the balance below zero
 * (400 insufficient_balance). Writes one 'admin_adjustment' ledger row under
 * the user row lock; replaying the same key + payload returns the original
 * result with no second ledger row, the same key with a different payload is
 * 409 idempotency_key_reused_with_different_request. Audit-logged; the user
 * is notified (walletActivity preference honoured).
 * -> { userId, balanceUsd, adjustmentUsd }
 */
adminUsersRoute.post("/:id/adjust-balance", requireAdminAuth(), async (c) => {
  const id = c.req.param("id");
  if (!/^\d{1,19}$/.test(id)) return c.json({ error: "invalid_id" }, 400);
  const parsedBody = await parseSchemaBody(c.req, {
    amountUsd: { type: "number", error: "invalid_amount" },
    reason: { type: "string", error: "invalid_reason" },
    idempotencyKey: { type: "string", nullable: true, error: "invalid_idempotency_key" },
  });
  if (!parsedBody.ok) return c.json({ error: parsedBody.error, field: parsedBody.field }, 400);
  const body = parsedBody.body;
  const parsed = parseAdjustBalance(body);
  if (!parsed.ok) return c.json({ error: parsed.error }, 400);
  const clientKey = c.req.header("Idempotency-Key") ?? (body.idempotencyKey as string | undefined);
  if (!isValidIdempotencyKey(clientKey)) {
    return c.json(
      {
        error: "idempotency_key_required",
        message: "Send an Idempotency-Key header (8-128 chars).",
      },
      400,
    );
  }
  const { amountUsd, reason } = parsed.value;
  const ledgerKey = adjustmentIdempotencyKey(clientKey);
  const sql = db(c);
  const result = await sql.begin(async (tx) => {
    const [user] = await tx<{ telegram_id: string }[]>`
      select telegram_id from users where telegram_id = ${id}::bigint for update
    `;
    if (!user) return { error: "not_found" as const, status: 404 as const };

    const [prior] = await tx<{ amount_usd: string; metadata: Record<string, unknown> }[]>`
      select amount_usd, metadata from wallet_transactions
      where user_id = ${id}::bigint and idempotency_key = ${ledgerKey}
    `;
    if (prior) {
      const samePayload =
        Number(prior.amount_usd) === amountUsd && prior.metadata?.reason === reason;
      if (!samePayload) {
        return {
          error: "idempotency_key_reused_with_different_request" as const,
          status: 409 as const,
        };
      }
      return {
        userId: id,
        balanceUsd: Number(prior.metadata?.balanceAfterUsd ?? 0),
        adjustmentUsd: amountUsd,
        replay: true,
      };
    }

    const [wallet] = await tx<{ balance: string }[]>`
      select coalesce(sum(amount_usd), 0) as balance
      from wallet_transactions where user_id = ${id}::bigint
    `;
    const applied = applyAdjustment(Number(wallet?.balance ?? 0), amountUsd);
    if (!applied.ok) {
      return {
        error: "insufficient_balance" as const,
        status: 400 as const,
        balanceUsd: Number(wallet?.balance ?? 0),
      };
    }
    await tx`
      insert into wallet_transactions (user_id, amount_usd, type, idempotency_key, metadata)
      values (${id}::bigint, ${amountUsd}, 'admin_adjustment', ${ledgerKey},
              ${tx.json({ reason, adminId: c.var.admin.sub, balanceAfterUsd: applied.balanceUsd })})
    `;
    await writeAdminAudit(tx, {
      adminId: c.var.admin.sub,
      action: "user.adjust_balance",
      entityType: "user",
      entityId: id,
      metadata: { amountUsd, reason, balanceAfterUsd: applied.balanceUsd },
    });
    await enqueueNotification(tx, {
      userId: id,
      type: "admin_adjustment",
      title: "Balance adjusted",
      body: `An admin ${amountUsd >= 0 ? "credited" : "debited"} $${Math.abs(amountUsd).toFixed(2)} ${amountUsd >= 0 ? "to" : "from"} your wallet. Reason: ${reason}. New balance: $${applied.balanceUsd.toFixed(2)}.`,
      metadata: { amountUsd, balanceAfterUsd: applied.balanceUsd },
    });
    return { userId: id, balanceUsd: applied.balanceUsd, adjustmentUsd: amountUsd, replay: false };
  });
  if ("error" in result) {
    return c.json(
      result.error === "insufficient_balance"
        ? { error: result.error, balanceUsd: result.balanceUsd }
        : { error: result.error },
      result.status,
    );
  }
  if (!result.replay) {
    dispatchOutboxSoon(sql, c.env);
  }
  return c.json({
    userId: result.userId,
    balanceUsd: result.balanceUsd,
    adjustmentUsd: result.adjustmentUsd,
  });
});

/**
 * POST /api/admin/users/:id/ban { banned: boolean, reason? }
 * :id is the Telegram ID. Banned users are blocked from buying tickets,
 * top-ups, and withdrawals (403 account_suspended); reads keep working.
 * Pending top-ups/withdrawals are left untouched and remain admin-actionable
 * (money already held/claimed is never auto-cancelled). Unban clears
 * banned_at/ban_reason. Repeat ban/unban is safe. Audit-logged.
 * -> { userId, banned, bannedAt, banReason } (bannedAt epoch ms, as in list/detail)
 */
adminUsersRoute.post("/:id/ban", requireAdminAuth(), async (c) => {
  const id = c.req.param("id");
  if (!/^\d{1,19}$/.test(id)) return c.json({ error: "invalid_id" }, 400);
  const parsedBody = await parseSchemaBody(c.req, {
    banned: { type: "boolean", error: "invalid_banned" },
    reason: { type: "string", nullable: true, error: "invalid_reason" },
    note: { type: "string", nullable: true, error: "invalid_reason" },
  });
  if (!parsedBody.ok) return c.json({ error: parsedBody.error, field: parsedBody.field }, 400);
  const parsed = parseBan(parsedBody.body);
  if (!parsed.ok) return c.json({ error: parsed.error }, 400);
  const { banned, reason } = parsed.value;
  const sql = db(c);
  const result = await sql.begin(async (tx) => {
    const [user] = await tx<{ telegram_id: string; banned_at: Date | null }[]>`
      select telegram_id, banned_at from users where telegram_id = ${id}::bigint for update
    `;
    if (!user) return { error: "not_found" as const, status: 404 as const };
    const wasBanned = user.banned_at !== null;
    const [updated] = banned
      ? await tx<{ banned_at: Date | null; ban_reason: string | null }[]>`
          update users
          set banned_at = coalesce(banned_at, now()), ban_reason = ${reason}
          where telegram_id = ${id}::bigint
          returning banned_at, ban_reason
        `
      : await tx<{ banned_at: Date | null; ban_reason: string | null }[]>`
          update users set banned_at = null, ban_reason = null
          where telegram_id = ${id}::bigint
          returning banned_at, ban_reason
        `;
    await writeAdminAudit(tx, {
      adminId: c.var.admin.sub,
      action: banned ? "user.ban" : "user.unban",
      entityType: "user",
      entityId: id,
      metadata: { reason, wasBanned },
    });
    if (banned !== wasBanned) {
      await enqueueNotification(tx, {
        userId: id,
        type: banned ? "account_suspended" : "account_restored",
        title: banned ? "Account suspended" : "Account restored",
        body: banned
          ? `Your account has been suspended. Ticket purchases, top-ups, and withdrawals are disabled.${reason ? ` Reason: ${reason}.` : ""}`
          : "Your account suspension has been lifted.",
        metadata: {},
      });
    }
    return {
      userId: id,
      banned,
      bannedAt: updated?.banned_at ? new Date(updated.banned_at).getTime() : null,
      banReason: updated?.ban_reason ?? null,
      changed: banned !== wasBanned,
    };
  });
  if ("error" in result) return c.json({ error: result.error }, result.status);
  if (result.changed) {
    dispatchOutboxSoon(sql, c.env);
  }
  return c.json({
    userId: result.userId,
    banned: result.banned,
    bannedAt: result.bannedAt,
    banReason: result.banReason,
  });
});
