import type { DbClient } from "@/lib/db/client";
import { sharedTtlCache } from "@/lib/ttlCache";

// Admin stats (best-practices item 12): single-pass conditional aggregates
// (each table scanned once, index-only where the 0015 covering indexes
// apply) behind a 45s in-process TTL cache with single-flight loading.
// Stats are operational aggregates, not money state: a ≤45s-stale figure
// is the accepted contract here (plan.md item 12), while balances/queues
// themselves are never cached. Group C may call invalidateAdminStats()
// from admin mutations (item 14) to tighten freshness further.

export const ADMIN_STATS_TTL_MS = 45_000;

export interface AdminStats {
  totalUsers: number;
  openItems: number;
  totalItems: number;
  ticketsSold: number;
  totalTopupsUsd: number;
  totalTicketSalesUsd: number;
  totalPayoutsUsd: number;
  totalRefundsUsd: number;
  walletLiabilityUsd: number;
  pendingTopups: number;
  pendingWithdrawals: number;
  pendingWithdrawalsUsd: number;
  pendingKyc: number;
  totalReferrals: number;
  totalTopupsRial: number;
  totalTopupsRialUsd: number;
  pendingTopupsRial: number;
  totalWithdrawalsPaidRial: number;
  totalWithdrawalsPaidRialUsdHeld: number;
  pendingWithdrawalsRial: number;
}

export async function loadAdminStats(sql: DbClient): Promise<AdminStats> {
  const [row] = await sql<Record<string, string>[]>`
    with users_agg as (
      select count(*) as total_users from users
    ), items_agg as (
      select count(*) as total_items,
             count(*) filter (where status = 'open') as open_items,
             coalesce(sum(tickets_sold), 0) as tickets_sold
      from items
    ), ledger_agg as (
      select coalesce(sum(amount_usd) filter (
               where type in ('topup_crypto','topup_stars','topup_irr','topup_manual')), 0)
               as total_topups_usd,
             coalesce(-sum(amount_usd) filter (where type = 'ticket_purchase'), 0)
               as total_ticket_sales_usd,
             coalesce(sum(amount_usd) filter (where type = 'payout'), 0) as total_payouts_usd,
             coalesce(sum(amount_usd) filter (where type = 'refund'), 0) as total_refunds_usd,
             coalesce(sum(amount_usd), 0) as wallet_liability_usd
      from wallet_transactions
    ), topups_agg as (
      select count(*) filter (where status = 'pending' and method = 'manual') as pending_topups,
             coalesce(sum(amount_rial) filter
               (where currency = 'IRR' and status = 'confirmed'), 0) as total_topups_rial,
             coalesce(sum(quoted_amount_usd) filter
               (where currency = 'IRR' and status = 'confirmed'), 0) as total_topups_rial_usd,
             coalesce(sum(amount_rial) filter
               (where currency = 'IRR' and status = 'pending'), 0) as pending_topups_rial
      from wallet_topup_requests
    ), withdrawals_agg as (
      select count(*) filter (where status = 'pending') as pending_withdrawals,
             coalesce(sum(amount_usd) filter (where status = 'pending'), 0)
               as pending_withdrawals_usd,
             coalesce(sum(amount_rial) filter
               (where currency = 'IRR' and status = 'paid'), 0)
               as total_withdrawals_paid_rial,
             coalesce(sum(usd_held) filter
               (where currency = 'IRR' and status = 'paid'), 0)
               as total_withdrawals_paid_rial_usd_held,
             coalesce(sum(amount_rial) filter
               (where currency = 'IRR' and status = 'pending'), 0) as pending_withdrawals_rial
      from withdrawal_requests
    ), misc_agg as (
      select (select count(*) from kyc_submissions where status = 'pending') as pending_kyc,
             (select count(*) from referrals) as total_referrals
    )
    select users_agg.total_users,
           items_agg.total_items, items_agg.open_items, items_agg.tickets_sold,
           ledger_agg.total_topups_usd, ledger_agg.total_ticket_sales_usd,
           ledger_agg.total_payouts_usd, ledger_agg.total_refunds_usd,
           ledger_agg.wallet_liability_usd,
           topups_agg.pending_topups, topups_agg.total_topups_rial,
           topups_agg.total_topups_rial_usd, topups_agg.pending_topups_rial,
           withdrawals_agg.pending_withdrawals, withdrawals_agg.pending_withdrawals_usd,
           withdrawals_agg.total_withdrawals_paid_rial,
           withdrawals_agg.total_withdrawals_paid_rial_usd_held,
           withdrawals_agg.pending_withdrawals_rial,
           misc_agg.pending_kyc, misc_agg.total_referrals
    from users_agg, items_agg, ledger_agg, topups_agg, withdrawals_agg, misc_agg
  `;
  const num = (k: string) => Number(row?.[k] ?? 0);
  return {
    totalUsers: num("total_users"),
    openItems: num("open_items"),
    totalItems: num("total_items"),
    ticketsSold: num("tickets_sold"),
    totalTopupsUsd: num("total_topups_usd"),
    totalTicketSalesUsd: num("total_ticket_sales_usd"),
    totalPayoutsUsd: num("total_payouts_usd"),
    totalRefundsUsd: num("total_refunds_usd"),
    walletLiabilityUsd: num("wallet_liability_usd"),
    pendingTopups: num("pending_topups"),
    pendingWithdrawals: num("pending_withdrawals"),
    pendingWithdrawalsUsd: num("pending_withdrawals_usd"),
    pendingKyc: num("pending_kyc"),
    totalReferrals: num("total_referrals"),
    totalTopupsRial: num("total_topups_rial"),
    totalTopupsRialUsd: num("total_topups_rial_usd"),
    pendingTopupsRial: num("pending_topups_rial"),
    totalWithdrawalsPaidRial: num("total_withdrawals_paid_rial"),
    totalWithdrawalsPaidRialUsdHeld: num("total_withdrawals_paid_rial_usd_held"),
    pendingWithdrawalsRial: num("pending_withdrawals_rial"),
  };
}

export function getAdminStatsCached(sql: DbClient): Promise<AdminStats> {
  return sharedTtlCache.getOrLoad("admin:stats", ADMIN_STATS_TTL_MS, () => loadAdminStats(sql));
}

export interface AdminStatsDay {
  date: string;
  newUsers: number;
  itemsCreated: number;
  ticketsSold: number;
  ticketSalesUsd: number;
  topupsUsd: number;
  payoutsUsd: number;
  refundsUsd: number;
  withdrawalsPaidUsd: number;
  drawsCompleted: number;
  topupsRial: number;
  withdrawalsPaidRial: number;
}

/**
 * Daily UTC buckets, oldest first, zero-filled. One GROUP BY pass per table
 * over the requested window (range-filtered so created_at indexes apply),
 * left-joined onto the bucket series — replacing the per-bucket scalar
 * subqueries (days × ~11 scans).
 */
export async function loadAdminStatsTimeseries(
  sql: DbClient,
  days: number,
): Promise<AdminStatsDay[]> {
  const rows = await sql<Record<string, string>[]>`
    with bounds as (
      select ((now() at time zone 'utc')::date - (${days}::int - 1)) as start_day,
             (now() at time zone 'utc')::date as end_day
    ), buckets as (
      select generate_series(start_day, end_day, interval '1 day')::date as day from bounds
    ), users_by_day as (
      select (u.created_at at time zone 'utc')::date as day, count(*) as new_users
      from users u, bounds b
      where u.created_at >= (b.start_day::timestamp at time zone 'utc')
        and u.created_at < ((b.end_day + 1)::timestamp at time zone 'utc')
      group by 1
    ), items_by_day as (
      select (i.created_at at time zone 'utc')::date as day, count(*) as items_created
      from items i, bounds b
      where i.created_at >= (b.start_day::timestamp at time zone 'utc')
        and i.created_at < ((b.end_day + 1)::timestamp at time zone 'utc')
      group by 1
    ), tickets_by_day as (
      select (t.created_at at time zone 'utc')::date as day, count(*) as tickets_sold
      from tickets t, bounds b
      where t.created_at >= (b.start_day::timestamp at time zone 'utc')
        and t.created_at < ((b.end_day + 1)::timestamp at time zone 'utc')
      group by 1
    ), ledger_by_day as (
      select (w.created_at at time zone 'utc')::date as day,
             coalesce(-sum(w.amount_usd) filter (where w.type = 'ticket_purchase'), 0)
               as ticket_sales_usd,
             coalesce(sum(w.amount_usd) filter (
               where w.type in ('topup_crypto','topup_stars','topup_irr','topup_manual')), 0)
               as topups_usd,
             coalesce(sum(w.amount_usd) filter (where w.type = 'payout'), 0) as payouts_usd,
             coalesce(sum(w.amount_usd) filter (where w.type = 'refund'), 0) as refunds_usd
      from wallet_transactions w, bounds b
      where w.created_at >= (b.start_day::timestamp at time zone 'utc')
        and w.created_at < ((b.end_day + 1)::timestamp at time zone 'utc')
      group by 1
    ), withdrawals_by_day as (
      select (wr.reviewed_at at time zone 'utc')::date as day,
             coalesce(sum(wr.amount_usd), 0) as withdrawals_paid_usd,
             coalesce(sum(wr.amount_rial) filter (where wr.currency = 'IRR'), 0)
               as withdrawals_paid_rial
      from withdrawal_requests wr, bounds b
      where wr.status = 'paid' and wr.reviewed_at is not null
        and wr.reviewed_at >= (b.start_day::timestamp at time zone 'utc')
        and wr.reviewed_at < ((b.end_day + 1)::timestamp at time zone 'utc')
      group by 1
    ), draws_by_day as (
      select (d.completed_at at time zone 'utc')::date as day, count(*) as draws_completed
      from draws d, bounds b
      where d.completed_at is not null
        and d.completed_at >= (b.start_day::timestamp at time zone 'utc')
        and d.completed_at < ((b.end_day + 1)::timestamp at time zone 'utc')
      group by 1
    ), topups_rial_by_day as (
      select (t.confirmed_at at time zone 'utc')::date as day,
             coalesce(sum(t.amount_rial), 0) as topups_rial
      from wallet_topup_requests t, bounds b
      where t.currency = 'IRR' and t.status = 'confirmed' and t.confirmed_at is not null
        and t.confirmed_at >= (b.start_day::timestamp at time zone 'utc')
        and t.confirmed_at < ((b.end_day + 1)::timestamp at time zone 'utc')
      group by 1
    )
    select b.day::text as date,
           coalesce(u.new_users, 0) as new_users,
           coalesce(i.items_created, 0) as items_created,
           coalesce(t.tickets_sold, 0) as tickets_sold,
           coalesce(l.ticket_sales_usd, 0) as ticket_sales_usd,
           coalesce(l.topups_usd, 0) as topups_usd,
           coalesce(l.payouts_usd, 0) as payouts_usd,
           coalesce(l.refunds_usd, 0) as refunds_usd,
           coalesce(w.withdrawals_paid_usd, 0) as withdrawals_paid_usd,
           coalesce(d.draws_completed, 0) as draws_completed,
           coalesce(tr.topups_rial, 0) as topups_rial,
           coalesce(w.withdrawals_paid_rial, 0) as withdrawals_paid_rial
    from buckets b
    left join users_by_day u on u.day = b.day
    left join items_by_day i on i.day = b.day
    left join tickets_by_day t on t.day = b.day
    left join ledger_by_day l on l.day = b.day
    left join withdrawals_by_day w on w.day = b.day
    left join draws_by_day d on d.day = b.day
    left join topups_rial_by_day tr on tr.day = b.day
    order by b.day asc
  `;
  const num = (r: Record<string, string>, k: string) => Number(r[k] ?? 0);
  return rows.map((r) => ({
    date: r.date as string,
    newUsers: num(r, "new_users"),
    itemsCreated: num(r, "items_created"),
    ticketsSold: num(r, "tickets_sold"),
    ticketSalesUsd: num(r, "ticket_sales_usd"),
    topupsUsd: num(r, "topups_usd"),
    payoutsUsd: num(r, "payouts_usd"),
    refundsUsd: num(r, "refunds_usd"),
    withdrawalsPaidUsd: num(r, "withdrawals_paid_usd"),
    drawsCompleted: num(r, "draws_completed"),
    topupsRial: num(r, "topups_rial"),
    withdrawalsPaidRial: num(r, "withdrawals_paid_rial"),
  }));
}

export function getAdminStatsTimeseriesCached(
  sql: DbClient,
  days: number,
): Promise<AdminStatsDay[]> {
  return sharedTtlCache.getOrLoad(`admin:stats:timeseries:${days}`, ADMIN_STATS_TTL_MS, () =>
    loadAdminStatsTimeseries(sql, days),
  );
}

/** Drop cached stats (e.g. after an admin mutation, item 14). */
export function invalidateAdminStats(): void {
  sharedTtlCache.invalidate("admin:stats");
}
