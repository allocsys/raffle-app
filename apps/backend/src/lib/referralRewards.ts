import type postgres from "postgres";
import { notificationText } from "@/lib/i18n";
import { enqueueNotification } from "@/lib/outbox";

/** Invited friends who must buy a ticket for each free ticket. */
export const FRIENDS_PER_FREE_TICKET = 5;

/**
 * Invited friends holding at least one paid, unrefunded ticket purchase. Free
 * tickets never count, and neither does a pair who referred each other.
 */
export async function countQualifiedFriends(
  sql: postgres.Sql | postgres.TransactionSql,
  referrerId: string | number,
): Promise<number> {
  const [row] = await sql<{ n: string }[]>`
    select count(*) as n from referrals r
    where r.referrer_id = ${referrerId} and r.referred_id <> r.referrer_id
      and not exists (select 1 from referrals c
        where c.referrer_id = r.referred_id and c.referred_id = r.referrer_id)
      and exists (select 1 from wallet_transactions p
        where p.user_id = r.referred_id and p.type = 'ticket_purchase' and p.amount_usd < 0
          and not exists (select 1 from wallet_transactions f
            where f.user_id = p.user_id and f.type = 'refund' and f.reference_id = p.reference_id))`;
  return Number(row?.n ?? 0);
}

/**
 * Brings a referrer's free tickets in line with their qualified friends: grants
 * new milestones once, and withdraws unused ones that refunds no longer support.
 */
export async function syncFreeTickets(
  tx: postgres.TransactionSql,
  referrerId: string | number,
): Promise<void> {
  await tx`select pg_advisory_xact_lock(hashtext(${`free-ticket:${referrerId}`}))`;
  const earned = Math.floor(
    (await countQualifiedFriends(tx, referrerId)) / FRIENDS_PER_FREE_TICKET,
  );
  await tx`delete from referral_free_tickets
    where user_id = ${referrerId} and used_at is null and milestone > ${earned}`;
  for (let milestone = 1; milestone <= earned; milestone++) {
    const [granted] = await tx<{ id: string }[]>`
      insert into referral_free_tickets (user_id, milestone) values (${referrerId}, ${milestone})
      on conflict (user_id, milestone) do nothing returning id`;
    if (granted) {
      await enqueueNotification(tx, {
        userId: String(referrerId),
        type: "referral_bonus",
        text: notificationText("referral_free_ticket", {}),
        metadata: { freeTicketId: granted.id },
      });
    }
  }
}
