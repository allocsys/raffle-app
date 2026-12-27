import type postgres from "postgres";
import {
  exceedsDailyLimit,
  remainingDailyLimit,
  utcDayWindow,
  type UserLimits,
} from "@/lib/gapfill";
import { roundUsd } from "@/lib/economics";

type Sql = postgres.Sql | postgres.TransactionSql;

// Responsible-play daily limits (UTC day boundary, resets 00:00 UTC).
//  - Deposit usage: top-up requests submitted today in status pending/confirmed,
//    valued at their locked/quoted USD (manual = requested amount, Stars/rial =
//    quoted_amount_usd). Pending counts so the manual-review queue can't be used
//    to bypass the limit; rejected/failed/expired free the allowance again.
//    First-charge/referral bonuses are not deposits and don't count.
//  - Ticket-spend usage: today's ticket purchases net of today's refunds
//    (clamped at 0, so a refund of yesterday's purchase can't create headroom
//    beyond the limit).
// Enforcement callers must hold the user row lock (select ... for update) so
// concurrent submissions/purchases serialize against the same usage figure.

export interface DailyUsage {
  depositUsedTodayUsd: number;
  ticketSpendUsedTodayUsd: number;
  dayStartUtc: string;
  resetsAt: string;
}

export async function loadUserLimits(sql: Sql, userId: string | number): Promise<UserLimits> {
  const [row] = await sql<
    { daily_deposit_limit_usd: string | null; daily_ticket_spend_limit_usd: string | null }[]
  >`
    select daily_deposit_limit_usd, daily_ticket_spend_limit_usd
    from users where telegram_id = ${userId}
  `;
  return {
    dailyDepositLimitUsd:
      row?.daily_deposit_limit_usd != null ? Number(row.daily_deposit_limit_usd) : null,
    dailyTicketSpendLimitUsd:
      row?.daily_ticket_spend_limit_usd != null ? Number(row.daily_ticket_spend_limit_usd) : null,
  };
}

export async function loadDailyUsage(
  sql: Sql,
  userId: string | number,
  now: Date = new Date(),
): Promise<DailyUsage> {
  const { start, nextStart } = utcDayWindow(now);
  const [deposits] = await sql<{ total: string }[]>`
    select coalesce(sum(
      coalesce(quoted_amount_usd, amount_usd,
        case when method = 'manual' then requested_amount else 0 end)
    ), 0) as total
    from wallet_topup_requests
    where user_id = ${userId}
      and status in ('pending', 'confirmed')
      and created_at >= ${start} and created_at < ${nextStart}
  `;
  const [spend] = await sql<{ total: string }[]>`
    select coalesce(-sum(amount_usd), 0) as total
    from wallet_transactions
    where user_id = ${userId}
      and type in ('ticket_purchase', 'refund')
      and created_at >= ${start} and created_at < ${nextStart}
  `;
  return {
    depositUsedTodayUsd: roundUsd(Number(deposits?.total ?? 0)),
    ticketSpendUsedTodayUsd: Math.max(0, roundUsd(Number(spend?.total ?? 0))),
    dayStartUtc: start.toISOString(),
    resetsAt: nextStart.toISOString(),
  };
}

export interface LimitBreach {
  error: "daily_deposit_limit_exceeded" | "daily_ticket_spend_limit_exceeded";
  limitUsd: number;
  usedTodayUsd: number;
  remainingUsd: number;
  resetsAt: string;
}

/** Null when the deposit fits (or no limit). Caller holds the user row lock. */
export async function checkDepositLimit(
  sql: Sql,
  userId: string | number,
  amountUsd: number,
): Promise<LimitBreach | null> {
  const limits = await loadUserLimits(sql, userId);
  if (limits.dailyDepositLimitUsd === null) return null;
  const usage = await loadDailyUsage(sql, userId);
  if (!exceedsDailyLimit(limits.dailyDepositLimitUsd, usage.depositUsedTodayUsd, amountUsd)) {
    return null;
  }
  return {
    error: "daily_deposit_limit_exceeded",
    limitUsd: limits.dailyDepositLimitUsd,
    usedTodayUsd: usage.depositUsedTodayUsd,
    remainingUsd: remainingDailyLimit(limits.dailyDepositLimitUsd, usage.depositUsedTodayUsd) ?? 0,
    resetsAt: usage.resetsAt,
  };
}

/** Null when the purchase fits (or no limit). Caller holds the user row lock. */
export async function checkTicketSpendLimit(
  sql: Sql,
  userId: string | number,
  amountUsd: number,
): Promise<LimitBreach | null> {
  const limits = await loadUserLimits(sql, userId);
  if (limits.dailyTicketSpendLimitUsd === null) return null;
  const usage = await loadDailyUsage(sql, userId);
  if (!exceedsDailyLimit(limits.dailyTicketSpendLimitUsd, usage.ticketSpendUsedTodayUsd, amountUsd)) {
    return null;
  }
  return {
    error: "daily_ticket_spend_limit_exceeded",
    limitUsd: limits.dailyTicketSpendLimitUsd,
    usedTodayUsd: usage.ticketSpendUsedTodayUsd,
    remainingUsd:
      remainingDailyLimit(limits.dailyTicketSpendLimitUsd, usage.ticketSpendUsedTodayUsd) ?? 0,
    resetsAt: usage.resetsAt,
  };
}

export function limitsResponse(limits: UserLimits, usage: DailyUsage) {
  return {
    limits: {
      dailyDepositLimitUsd: limits.dailyDepositLimitUsd,
      dailyTicketSpendLimitUsd: limits.dailyTicketSpendLimitUsd,
    },
    usage: {
      depositUsedTodayUsd: usage.depositUsedTodayUsd,
      ticketSpendUsedTodayUsd: usage.ticketSpendUsedTodayUsd,
      depositRemainingTodayUsd: remainingDailyLimit(
        limits.dailyDepositLimitUsd,
        usage.depositUsedTodayUsd,
      ),
      ticketSpendRemainingTodayUsd: remainingDailyLimit(
        limits.dailyTicketSpendLimitUsd,
        usage.ticketSpendUsedTodayUsd,
      ),
      dayStartUtc: usage.dayStartUtc,
      resetsAt: usage.resetsAt,
    },
  };
}
