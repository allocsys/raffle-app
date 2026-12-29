import type postgres from "postgres";

type Sql = postgres.Sql | postgres.TransactionSql;

/**
 * Cash-withdrawable balance. Bonus credits (first charge, referral) are
 * spend-only: they stay locked until the same amount has been spent on
 * tickets (net of refunds). Money paths must call this under the user row lock.
 */
export async function loadWithdrawableBalance(sql: Sql, userId: string | number): Promise<string> {
  const [row] = await sql<{ withdrawable: string }[]>`
    select greatest(0, balance - greatest(0, bonus - greatest(0, spent))) as withdrawable
    from (
      select
        coalesce(sum(amount_usd), 0) as balance,
        coalesce(sum(amount_usd) filter (where type in ('first_charge_bonus', 'referral_bonus', 'referral_tier_bonus', 'referral_tier_clawback')), 0) as bonus,
        coalesce(-sum(amount_usd) filter (where type in ('ticket_purchase', 'refund')), 0) as spent
      from wallet_transactions where user_id = ${userId}
    ) totals
  `;
  return String(row?.withdrawable ?? "0");
}
