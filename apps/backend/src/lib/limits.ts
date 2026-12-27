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

// A queued raise/removal takes effect once its timestamp passes (no job needed).
const effectiveDeposit = (sql: Sql) =>
  sql`case when u.pending_deposit_limit_at <= now() then u.pending_deposit_limit_usd else u.daily_deposit_limit_usd end`;
const effectiveSpend = (sql: Sql) =>
  sql`case when u.pending_ticket_spend_limit_at <= now() then u.pending_ticket_spend_limit_usd else u.daily_ticket_spend_limit_usd end`;

export async function loadUserLimits(sql: Sql, userId: string | number): Promise<UserLimits> {
  const [row] = await sql<
    { daily_deposit_limit_usd: string | null; daily_ticket_spend_limit_usd: string | null }[]
  >`
    select ${effectiveDeposit(sql)} as daily_deposit_limit_usd,
           ${effectiveSpend(sql)} as daily_ticket_spend_limit_usd
    from users u where u.telegram_id = ${userId}
  `;
  return {
    dailyDepositLimitUsd:
      row?.daily_deposit_limit_usd != null ? Number(row.daily_deposit_limit_usd) : null,
    dailyTicketSpendLimitUsd:
      row?.daily_ticket_spend_limit_usd != null ? Number(row.daily_ticket_spend_limit_usd) : null,
  };
}

/**
 * Deposit + ticket-spend usage in ONE query (item 30): two index-backed
 * aggregates as CTEs in a single round trip / snapshot, instead of two
 * sequential queries.
 */
export async function loadDailyUsage(
  sql: Sql,
  userId: string | number,
  now: Date = new Date(),
): Promise<DailyUsage> {
  const { start, nextStart } = utcDayWindow(now);
  const [row] = await sql<{ deposit_total: string; spend_total: string }[]>`
    with deposits as (
      select coalesce(sum(
        coalesce(quoted_amount_usd, amount_usd,
          case when method = 'manual' then requested_amount else 0 end)
      ), 0) as total
      from wallet_topup_requests
      where user_id = ${userId}
        and status in ('pending', 'confirmed')
        and created_at >= ${start} and created_at < ${nextStart}
    ), spend as (
      select coalesce(-sum(amount_usd), 0) as total
      from wallet_transactions
      where user_id = ${userId}
        and type in ('ticket_purchase', 'refund')
        and created_at >= ${start} and created_at < ${nextStart}
    )
    select deposits.total as deposit_total, spend.total as spend_total
    from deposits, spend
  `;
  return {
    depositUsedTodayUsd: roundUsd(Number(row?.deposit_total ?? 0)),
    ticketSpendUsedTodayUsd: Math.max(0, roundUsd(Number(row?.spend_total ?? 0))),
    dayStartUtc: start.toISOString(),
    resetsAt: nextStart.toISOString(),
  };
}

/**
 * Limits + usage in one query for the enforcement checks: one round trip
 * under the caller's user row lock, one snapshot for both figures.
 */
export async function loadLimitsAndUsage(
  sql: Sql,
  userId: string | number,
  now: Date = new Date(),
): Promise<{ limits: UserLimits; usage: DailyUsage }> {
  const { start, nextStart } = utcDayWindow(now);
  const [row] = await sql<
    {
      daily_deposit_limit_usd: string | null;
      daily_ticket_spend_limit_usd: string | null;
      deposit_total: string;
      spend_total: string;
    }[]
  >`
    with deposits as (
      select coalesce(sum(
        coalesce(quoted_amount_usd, amount_usd,
          case when method = 'manual' then requested_amount else 0 end)
      ), 0) as total
      from wallet_topup_requests
      where user_id = ${userId}
        and status in ('pending', 'confirmed')
        and created_at >= ${start} and created_at < ${nextStart}
    ), spend as (
      select coalesce(-sum(amount_usd), 0) as total
      from wallet_transactions
      where user_id = ${userId}
        and type in ('ticket_purchase', 'refund')
        and created_at >= ${start} and created_at < ${nextStart}
    )
    select ${effectiveDeposit(sql)} as daily_deposit_limit_usd,
           ${effectiveSpend(sql)} as daily_ticket_spend_limit_usd,
           deposits.total as deposit_total, spend.total as spend_total
    from deposits, spend
    left join users u on u.telegram_id = ${userId}
  `;
  return {
    limits: {
      dailyDepositLimitUsd:
        row?.daily_deposit_limit_usd != null ? Number(row.daily_deposit_limit_usd) : null,
      dailyTicketSpendLimitUsd:
        row?.daily_ticket_spend_limit_usd != null ? Number(row.daily_ticket_spend_limit_usd) : null,
    },
    usage: {
      depositUsedTodayUsd: roundUsd(Number(row?.deposit_total ?? 0)),
      ticketSpendUsedTodayUsd: Math.max(0, roundUsd(Number(row?.spend_total ?? 0))),
      dayStartUtc: start.toISOString(),
      resetsAt: nextStart.toISOString(),
    },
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
  const { limits, usage } = await loadLimitsAndUsage(sql, userId);
  if (limits.dailyDepositLimitUsd === null) return null;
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
  const { limits, usage } = await loadLimitsAndUsage(sql, userId);
  if (limits.dailyTicketSpendLimitUsd === null) return null;
  if (
    !exceedsDailyLimit(limits.dailyTicketSpendLimitUsd, usage.ticketSpendUsedTodayUsd, amountUsd)
  ) {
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

export const LIMIT_COOLOFF_HOURS = 24;

export interface PendingChange {
  valueUsd: number | null;
  effectiveAt: string;
}

export interface PendingLimits {
  dailyDepositLimitUsd: PendingChange | null;
  dailyTicketSpendLimitUsd: PendingChange | null;
}

export async function loadPendingLimits(sql: Sql, userId: string | number): Promise<PendingLimits> {
  const [row] = await sql<
    {
      pending_deposit_limit_usd: string | null;
      pending_deposit_limit_at: Date | null;
      pending_ticket_spend_limit_usd: string | null;
      pending_ticket_spend_limit_at: Date | null;
    }[]
  >`
    select pending_deposit_limit_usd, pending_deposit_limit_at,
           pending_ticket_spend_limit_usd, pending_ticket_spend_limit_at
    from users where telegram_id = ${userId}
  `;
  const change = (value: string | null | undefined, at: Date | null | undefined) =>
    at && at.getTime() > Date.now()
      ? { valueUsd: value == null ? null : Number(value), effectiveAt: at.toISOString() }
      : null;
  return {
    dailyDepositLimitUsd: change(row?.pending_deposit_limit_usd, row?.pending_deposit_limit_at),
    dailyTicketSpendLimitUsd: change(
      row?.pending_ticket_spend_limit_usd,
      row?.pending_ticket_spend_limit_at,
    ),
  };
}

/**
 * Stores one limit. Tightening applies now and drops any queued change; raising
 * or removing is queued. Re-sending the queued value keeps its original time.
 * Caller holds the user row lock.
 */
export async function saveLimit(
  sql: Sql,
  userId: string | number,
  kind: "deposit" | "ticket_spend",
  current: number | null,
  next: number | null,
): Promise<void> {
  const live = sql(`daily_${kind}_limit_usd`);
  const queued = sql(`pending_${kind}_limit_usd`);
  const queuedAt = sql(`pending_${kind}_limit_at`);
  const loosens = current !== null && (next === null || next > current);
  if (!loosens) {
    await sql`
      update users set ${live} = ${next}, ${queued} = null, ${queuedAt} = null
      where telegram_id = ${userId}
    `;
    return;
  }
  await sql`
    update users
    set ${live} = ${current},
        ${queuedAt} = case
          when ${queuedAt} > now() and ${queued} is not distinct from ${next}::numeric then ${queuedAt}
          else now() + make_interval(hours => ${LIMIT_COOLOFF_HOURS})
        end,
        ${queued} = ${next}
    where telegram_id = ${userId}
  `;
}
