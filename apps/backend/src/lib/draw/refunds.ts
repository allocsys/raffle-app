import type postgres from "postgres";
import type { ItemRow } from "@/lib/db/types";
import { syncFreeTickets } from "@/lib/referralRewards";

/** Credits every buyer of an item what they actually paid (bundle-safe), once. */
export async function refundTicketBuyers(
  tx: postgres.TransactionSql,
  item: Pick<ItemRow, "id" | "ticket_price_usd">,
): Promise<void> {
  // Exactly-one refund per buyer (ledger unique index); actual paid (bundle-safe).
  await tx`
    insert into wallet_transactions (user_id, amount_usd, type, reference_id)
    select user_id, amount, 'refund', ${item.id} from (
      select user_id, -sum(amount_usd) as amount from wallet_transactions
      where type = 'ticket_purchase' and reference_id = ${item.id}
      group by user_id having sum(amount_usd) <> 0
      union all
      select t.user_id, count(*) * ${Number(item.ticket_price_usd)}::numeric
      from tickets t where t.item_id = ${item.id}
        and not exists (select 1 from wallet_transactions w
          where w.user_id = t.user_id and w.type = 'ticket_purchase'
            and w.reference_id = ${item.id})
      group by t.user_id
    ) refunds
    on conflict (user_id, type, reference_id) where reference_id is not null
      and type in ('topup_crypto','topup_stars','topup_irr','topup_manual','refund','payout',
                   'referral_bonus','first_charge_bonus','withdrawal_hold','withdrawal_refund',
                     'escrow_hold','escrow_release','escrow_payout','sponsor_share','listing_fee')
    do nothing
  `;
  // A refunded raffle gives back the free tickets spent on it, and its
  // purchases stop counting toward referrers' rewards.
  await tx`update referral_free_tickets set used_at = null, item_id = null
    where item_id = ${item.id}`;
  const referrers = await tx<{ referrer_id: string }[]>`
    select distinct r.referrer_id from referrals r
    join tickets t on t.user_id = r.referred_id
    where t.item_id = ${item.id} order by r.referrer_id`;
  for (const r of referrers) await syncFreeTickets(tx, r.referrer_id);
}
