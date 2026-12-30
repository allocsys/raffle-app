import { notificationText } from "@/lib/i18n";
import type postgres from "postgres";
import type { DbClient } from "@/lib/db/client";
import type { WalletTopupRequestRow, WalletTransactionType } from "@/lib/db/types";
import { topupColumns } from "@/lib/db/columns";
import { FIRST_CHARGE_BONUS_PCT } from "@/lib/payments/providers";
import {
  centsToUsdNumber,
  centsToUsdString,
  parseDecimalRate,
  quoteRialTopup,
} from "@/lib/payments/rial";
import { roundUsd } from "@/lib/economics";
import { enqueueNotification } from "@/lib/outbox";

// Single atomic confirmation path shared by: Stars successful_payment webhook, and admin
// approval of a manual top-up. Exactly-once via (a) request row lock + pending re-check,
// (b) user row lock (serializes first-charge bonus / referral bonus across concurrent
// top-ups of the same user), (c) ledger unique index on (user, type, reference_id).

export function topupTxType(method: WalletTopupRequestRow["method"]): WalletTransactionType {
  // Non-Stars methods are all manual, admin-reviewed credits now; historical
  // topup_crypto/topup_irr rows keep their old type, new credits are honest.
  if (method === "ton") return "topup_crypto"; // verified on-chain
  return method === "stars" ? "topup_stars" : "topup_manual";
}

export interface ApplyTopupConfirmationInput {
  requestId: string;
  amountUsd: number;
  providerChargeId?: string | null; // Telegram charge id (Stars); unique in DB
  reviewedBy?: string | null; // admin id for manual approvals
  reviewNote?: string | null;
  /** Rial only: admin-corrected rial amount. USD is recomputed with the SAME
   *  locked rate stored on the request, never the current settings rate. */
  correctedAmountRial?: bigint | null;
  /** Runs in the crediting transaction (e.g. the admin audit row). */
  onApplied?: (tx: postgres.TransactionSql) => Promise<void>;
}

/** Returns true if this call applied the credit, false if it was already resolved. */
export async function applyTopupConfirmation(
  sql: DbClient,
  input: ApplyTopupConfirmationInput,
): Promise<boolean> {
  return sql.begin(async (tx) => {
    const [req] = await tx<WalletTopupRequestRow[]>`
      select ${topupColumns(tx)} from wallet_topup_requests where id = ${input.requestId} for update
    `;
    if (!req) return false;
    // A Stars or TON payment that lands after expiry has still been paid: credit it.
    const paidLate =
      (req.method === "stars" || req.method === "ton") &&
      req.status === "expired" &&
      Boolean(input.providerChargeId);
    if (req.status !== "pending" && !paidLate) return false;

    // Rial: the credited USD is derived here from amount_rial (or the admin
    // correction) and the LOCKED rate on the row, floored to the cent. The
    // caller's amountUsd is not trusted for IRR rows, so a rate change after
    // submission can never change the credit.
    let amountUsd = roundUsd(input.amountUsd);
    let amountUsdText: string | null = null;
    let effectiveAmountRial: bigint | null = null;
    if (req.currency === "IRR") {
      const rate = parseDecimalRate(req.locked_rate_toman_per_usd ?? "");
      const storedRial = req.amount_rial ? BigInt(req.amount_rial) : null;
      effectiveAmountRial = input.correctedAmountRial ?? storedRial;
      if (!rate || effectiveAmountRial === null) return false;
      const quote = quoteRialTopup(effectiveAmountRial, rate);
      if (quote.usdCents <= 0n) return false;
      amountUsd = centsToUsdNumber(quote.usdCents);
      amountUsdText = centsToUsdString(quote.usdCents);
    }

    // Lock the user row: two concurrent first top-ups can no longer both see "no prior
    // top-up" and both pay the first-charge bonus (audit P1).
    await tx`select telegram_id from users where telegram_id = ${req.user_id} for update`;

    // TON credits whatever arrives, so a transfer under the minimum is credited
    // but earns no bonus and does not use up the "first top-up".
    const [settings] = await tx<{ min_deposit_usd: string }[]>`
      select min_deposit_usd from platform_settings where id = true
    `;
    const minTonUsd = Number(settings?.min_deposit_usd ?? 0);
    const qualifies = req.method !== "ton" || amountUsd >= minTonUsd;
    const [prior] = await tx<{ count: string }[]>`
      select count(*) as count from wallet_transactions
      where user_id = ${req.user_id}
        and type in ('topup_crypto', 'topup_stars', 'topup_irr', 'topup_manual')
        and not (type = 'topup_crypto' and amount_usd < ${minTonUsd})
    `;
    const isFirstEver = Number(prior?.count ?? "0") === 0;

    await tx`
      insert into wallet_transactions (user_id, amount_usd, type, reference_id, metadata)
      values (${req.user_id}, ${amountUsdText ?? amountUsd}, ${topupTxType(req.method)}, ${req.id},
              ${tx.json({
                providerChargeId: input.providerChargeId ?? null,
                manualMethod: req.manual_method,
                currency: req.currency ?? "USD",
                amountRial: effectiveAmountRial ? Number(effectiveAmountRial) : null,
                lockedRateTomanPerUsd: req.locked_rate_toman_per_usd
                  ? Number(req.locked_rate_toman_per_usd)
                  : null,
                quotedAmountUsd: req.currency === "IRR" ? amountUsd : null,
              })})
      on conflict (user_id, type, reference_id) where reference_id is not null
        and type in ('topup_crypto','topup_stars','topup_irr','topup_manual','refund','payout',
                     'referral_bonus','first_charge_bonus','withdrawal_hold','withdrawal_refund',
                       'escrow_hold','escrow_release','escrow_payout','sponsor_share','listing_fee')
      do nothing
    `;

    if (isFirstEver && qualifies) {
      const bonus = roundUsd(amountUsd * FIRST_CHARGE_BONUS_PCT);
      if (bonus > 0) {
        await tx`
          insert into wallet_transactions (user_id, amount_usd, type, reference_id, metadata)
          values (${req.user_id}, ${bonus}, 'first_charge_bonus', ${req.id},
                  ${tx.json({ baseTopupId: req.id })})
          on conflict (user_id, type, reference_id) where reference_id is not null
            and type in ('topup_crypto','topup_stars','topup_irr','topup_manual','refund','payout',
                         'referral_bonus','first_charge_bonus','withdrawal_hold','withdrawal_refund',
                       'escrow_hold','escrow_release','escrow_payout','sponsor_share','listing_fee')
          do nothing
        `;
      }
      await awardReferralBonusIfAny(tx, req.user_id);
    }

    await tx`
      update wallet_topup_requests
      set status = 'confirmed', amount_usd = ${amountUsdText ?? amountUsd},
          amount_rial = coalesce(${effectiveAmountRial?.toString() ?? null}::bigint, amount_rial),
          quoted_amount_usd = case when ${req.currency} = 'IRR'
            then ${amountUsdText}::numeric else quoted_amount_usd end,
          provider_charge_id = coalesce(${input.providerChargeId ?? null}, provider_charge_id),
          reviewed_by = coalesce(${input.reviewedBy ?? null}, reviewed_by),
          reviewed_at = case when ${input.reviewedBy ?? null}::uuid is null then reviewed_at else now() end,
          review_note = coalesce(${input.reviewNote ?? null}, review_note),
          confirmed_at = now()
      where id = ${req.id}
    `;

    await enqueueNotification(tx, {
      userId: req.user_id,
      type: "topup_confirmed",
      text:
        req.currency === "IRR" && effectiveAmountRial !== null
          ? notificationText("topup_confirmed_rial", {
              amountRial: effectiveAmountRial.toString(),
              amountUsd,
            })
          : notificationText("topup_confirmed", { amountUsd }),
      metadata: {
        topupRequestId: req.id,
        currency: req.currency ?? "USD",
        amountRial: effectiveAmountRial ? Number(effectiveAmountRial) : null,
        lockedRateTomanPerUsd: req.locked_rate_toman_per_usd
          ? Number(req.locked_rate_toman_per_usd)
          : null,
        quotedAmountUsd: req.currency === "IRR" ? amountUsd : null,
      },
    });
    await input.onApplied?.(tx);
    return true;
  });
}

/**
 * Referral reward: paid to the referrer when the referred user makes their FIRST
 * confirmed top-up (not at signup, to limit fake-account farming). Amount is the
 * admin-configurable platform_settings.referral_bonus_usd. Exactly once: the referrals
 * row is claimed with bonus_awarded_at under the referred user's row lock, and the
 * ledger insert carries the referral's unique bonus_reference.
 */
async function awardReferralBonusIfAny(
  tx: postgres.TransactionSql,
  referredUserId: string,
): Promise<void> {
  const [settings] = await tx<{ referral_bonus_usd: string }[]>`
    select referral_bonus_usd from platform_settings where id = true
  `;
  const bonus = roundUsd(Number(settings?.referral_bonus_usd ?? 0));
  if (!(bonus > 0)) return;
  const [claimed] = await tx<{ referrer_id: string; bonus_reference: string }[]>`
    update referrals
    set bonus_awarded_at = now(), bonus_amount_usd = ${bonus}
    where referred_id = ${referredUserId} and bonus_awarded_at is null
    returning referrer_id, bonus_reference
  `;
  if (!claimed) return;
  await tx`
    insert into wallet_transactions (user_id, amount_usd, type, reference_id, metadata)
    values (${claimed.referrer_id}, ${bonus}, 'referral_bonus', ${claimed.bonus_reference},
            ${tx.json({ referredUserId })})
    on conflict (user_id, type, reference_id) where reference_id is not null
      and type in ('topup_crypto','topup_stars','topup_irr','topup_manual','refund','payout',
                   'referral_bonus','first_charge_bonus','withdrawal_hold','withdrawal_refund',
                       'escrow_hold','escrow_release','escrow_payout','sponsor_share','listing_fee')
    do nothing
  `;
  await enqueueNotification(tx, {
    userId: claimed.referrer_id,
    type: "referral_bonus",
    text: notificationText("referral_bonus", { amountUsd: bonus }),
    metadata: { bonusReference: claimed.bonus_reference },
  });
}
