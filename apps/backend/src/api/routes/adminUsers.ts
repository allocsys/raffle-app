import { Hono } from "hono";
import type { Env } from "@/lib/env";
import { createDbClient } from "@/lib/db/client";
import { requireAdminAuth } from "@/api/middleware/adminAuth";
import { escapeLike } from "@/lib/discovery";
import { isIsoDateString, pageResult, parsePageParams } from "@/lib/pagination";

export const adminUsersRoute = new Hono<{ Bindings: Env }>();

interface AdminUserRow {
  telegram_id: string;
  username: string | null;
  first_name: string | null;
  last_name: string | null;
  language_code: string | null;
  kyc_status: string;
  referral_code: string | null;
  created_at: Date;
  balance_usd: string;
  tickets_count: string;
  referred_count: string;
}

type Sql = ReturnType<typeof createDbClient>;
const userSelect = (sql: Sql) => sql`
  u.telegram_id, u.username, u.first_name, u.last_name, u.language_code,
  u.kyc_status, u.referral_code, u.created_at,
  coalesce((select sum(amount_usd) from wallet_transactions w
    where w.user_id = u.telegram_id), 0) as balance_usd,
  (select count(*) from tickets t where t.user_id = u.telegram_id) as tickets_count,
  (select count(*) from referrals r where r.referrer_id = u.telegram_id) as referred_count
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
  if (k && !(k.length === 2 && isIsoDateString(k[0]) && typeof k[1] === "string")) {
    return c.json({ error: "invalid_cursor" }, 400);
  }
  const sql = createDbClient(c.env);
  const pattern = q ? `%${escapeLike(q)}%` : null;
  const exactId = /^\d{1,19}$/.test(q) ? q : null;
  const rows = await sql<AdminUserRow[]>`
    select ${userSelect(sql)} from users u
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
    -- cache-bust: now()
  `;
  const { page: pageRows, nextCursor } = pageResult(rows, page.limit, (r) => [
    new Date(r.created_at).toISOString(),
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
  const sql = createDbClient(c.env);
  const [row] = await sql<AdminUserRow[]>`
    select ${userSelect(sql)} from users u where u.telegram_id = ${id}::bigint
    -- cache-bust: now()
  `;
  if (!row) return c.json({ error: "not_found" }, 404);
  const [extra] = await sql<Record<string, string>[]>`
    select
      (select count(*) from wallet_topup_requests
        where user_id = ${id}::bigint and status = 'pending') as pending_topups,
      (select count(*) from wallet_topup_requests
        where user_id = ${id}::bigint and status = 'confirmed') as confirmed_topups,
      (select count(*) from withdrawal_requests
        where user_id = ${id}::bigint and status = 'pending') as pending_withdrawals,
      (select count(*) from withdrawal_requests
        where user_id = ${id}::bigint and status = 'paid') as paid_withdrawals,
      (select count(*) from draws where winner_user_id = ${id}::bigint) as wins,
      (select coalesce(sum(amount_usd), 0) from wallet_transactions
        where user_id = ${id}::bigint and type = 'referral_bonus') as referral_earned_usd,
      (select coalesce(-sum(amount_usd), 0) from wallet_transactions
        where user_id = ${id}::bigint and type = 'ticket_purchase') as ticket_spend_usd
    -- cache-bust: now()
  `;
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
