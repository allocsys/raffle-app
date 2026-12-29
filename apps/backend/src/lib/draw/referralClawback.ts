import type postgres from "postgres";
import { referralClawbackUsd } from "@/lib/economics";

/**
 * E5 refund clawback. Call INSIDE the draw-refund transaction (same tx as buyer
 * refunds) once per item. Exactly-once per purchase via idempotency key;
 * claws back unspent bonus only (balance floor 0, spent = capped platform loss).
 * NOTE: refund execution lives outside the E5/E6 bundle scope — waley wires
 * this one call into the refund path; until then clawback does not run.
 */
export async function clawbackReferralTierBonuses(
  tx: postgres.TransactionSql,
  itemId: string,
): Promise<{ clawedBackUsd: number; count: number }> {
  const bonuses = await tx<
    { user_id: string; amount_usd: string; metadata: { purchaseId?: string } }[]
  >`
    select user_id, amount_usd, metadata from wallet_transactions
    where reference_id = ${itemId} and type = 'referral_tier_bonus' for update`;
  let total = 0;
  for (const b of bonuses) {
    const purchaseId = b.metadata?.purchaseId;
    if (!purchaseId) continue;
    const [bal] = await tx<{ balance: string }[]>`
      select coalesce(sum(amount_usd),0) as balance from wallet_transactions where user_id = ${b.user_id}`;
    const claw = referralClawbackUsd(Number(b.amount_usd), Number(bal?.balance ?? 0));
    if (claw <= 0) continue;
    const inserted = await tx<{ id: string }[]>`
      insert into wallet_transactions (user_id, amount_usd, type, reference_id, idempotency_key, metadata)
      values (${b.user_id}, ${-claw}, 'referral_tier_clawback', ${itemId},
              ${`ref-tier-clawback:${purchaseId}`},
              ${tx.json({ purchaseId, bonusUsd: Number(b.amount_usd), clawedBackUsd: claw })})
      on conflict (user_id, idempotency_key) where idempotency_key is not null do nothing
      returning id`;
    if (inserted.length) total += claw;
  }
  return {
    clawedBackUsd: Math.round(total * 100) / 100,
    count: bonuses.length,
  };
}
