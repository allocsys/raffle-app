import type postgres from "postgres";

type Sql = postgres.Sql | postgres.TransactionSql;

const BONUS_TYPES = new Set([
  "first_charge_bonus",
  "referral_bonus",
  "referral_tier_bonus",
  "referral_tier_clawback",
]);

export interface LedgerEntry {
  type: string;
  amount_usd: string;
  reference_id: string | null;
}

/**
 * Bonus still locked, in cents, after replaying the ledger oldest first. Only
 * ticket spend made AFTER a bonus unlocks it; a refund locks again exactly what
 * that item's purchases had unlocked.
 */
export function lockedBonusCents(entries: LedgerEntry[]): number {
  let locked = 0;
  const unlockedByItem = new Map<string, number>();
  for (const e of entries) {
    const cents = Math.round(Number(e.amount_usd) * 100);
    const item = e.reference_id ?? "";
    if (BONUS_TYPES.has(e.type)) {
      locked = Math.max(0, locked + cents);
    } else if (e.type === "ticket_purchase") {
      const unlocked = Math.min(locked, -cents);
      locked -= unlocked;
      unlockedByItem.set(item, (unlockedByItem.get(item) ?? 0) + unlocked);
    } else if (e.type === "refund") {
      const relock = Math.min(cents, unlockedByItem.get(item) ?? 0);
      locked += relock;
      unlockedByItem.set(item, (unlockedByItem.get(item) ?? 0) - relock);
    }
  }
  return locked;
}

/**
 * Cash-withdrawable balance. Bonus credits (first charge, referral) are
 * spend-only. Money paths must call this under the user row lock.
 */
export async function loadWithdrawableBalance(sql: Sql, userId: string | number): Promise<string> {
  const [total] = await sql<{ balance: string }[]>`
    select coalesce(sum(amount_usd), 0) as balance
    from wallet_transactions where user_id = ${userId}
  `;
  const entries = await sql<LedgerEntry[]>`
    select type, amount_usd, reference_id from wallet_transactions
    where user_id = ${userId}
      and type in ('first_charge_bonus', 'referral_bonus', 'referral_tier_bonus',
                   'referral_tier_clawback', 'ticket_purchase', 'refund')
    order by created_at, (amount_usd < 0), id
  `;
  const balance = Math.round(Number(total?.balance ?? 0) * 100);
  return (Math.max(0, balance - lockedBonusCents(entries)) / 100).toFixed(2);
}
