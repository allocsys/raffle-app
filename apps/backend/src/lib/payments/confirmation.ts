import type { DbClient } from "@/lib/db/client";
import type { WalletTopupRequestRow, WalletTransactionType } from "@/lib/db/types";
import { FIRST_CHARGE_BONUS_PCT } from "@/lib/payments/providers";

// Extracted out of consumer.ts's pollPaymentConfirmation so this exact atomic transaction can be
// shared between two confirmation paths: the poll_payment_confirmation queue consumer (crypto/
// IRR, and Stars as a harmless eventual-consistency safety net -- see starsProvider.checkConfirmation),
// and bot.ts's successful_payment webhook handler (the real, primary confirmation path for
// Telegram Stars, which has no "check payment status" API to poll). Both call sites must apply
// the exact same ledger writes so a payment can never be credited twice or drift between the two
// entry points.
export function topupTxType(method: WalletTopupRequestRow["method"]): WalletTransactionType {
  switch (method) {
    case "usdt":
    case "bnb":
      return "topup_crypto";
    case "stars":
      return "topup_stars";
    case "irr":
      return "topup_irr";
  }
}

export interface ApplyTopupConfirmationInput {
  requestId: string;
  method: WalletTopupRequestRow["method"];
  userId: string; // WalletTopupRequestRow.user_id -- bigint-as-string, per postgres.js convention
  amountUsd: number;
  providerRef: string | null;
}

// Returns true if this call actually applied the confirmation, false if it was a no-op (already
// confirmed by a concurrent caller -- the `for update` row lock plus the `status = 'pending'`
// re-check inside the transaction is what makes this idempotent against exactly this race:
// e.g. the queue's poll_payment_confirmation and bot.ts's successful_payment webhook both firing
// for the same Stars request at nearly the same time).
export async function applyTopupConfirmation(
  sql: DbClient,
  input: ApplyTopupConfirmationInput,
): Promise<boolean> {
  return sql.begin(async (tx) => {
    const [lockedReq] = await tx<WalletTopupRequestRow[]>`
      select * from wallet_topup_requests where id = ${input.requestId} for update
    `;
    if (!lockedReq || lockedReq.status !== "pending") return false;

    const txType = topupTxType(input.method);

    // 1. Insert main top-up transaction
    await tx`
      insert into wallet_transactions (user_id, amount_usd, type, reference_id, metadata)
      values (${input.userId}, ${input.amountUsd}, ${txType}, ${input.requestId}, ${tx.json({ providerRef: input.providerRef })})
    `;

    // 2. Check whether user has any prior top-up transaction before this one
    const [priorTopup] = await tx<{ count: string }[]>`
      select count(*) as count
      from wallet_transactions
      where user_id = ${input.userId}
        and type in ('topup_crypto', 'topup_stars', 'topup_irr')
        and id != (select id from wallet_transactions where reference_id = ${input.requestId} order by created_at desc limit 1)
      -- cache-bust: now()
    `;

    const isFirstEver = Number(priorTopup?.count ?? "0") === 0;

    if (isFirstEver) {
      const bonusAmount = input.amountUsd * FIRST_CHARGE_BONUS_PCT;
      await tx`
        insert into wallet_transactions (user_id, amount_usd, type, reference_id, metadata)
        values (${input.userId}, ${bonusAmount}, 'first_charge_bonus', ${input.requestId}, ${tx.json({ baseTopupId: input.requestId })})
      `;
    }

    // 3. Update top-up request status
    await tx`
      update wallet_topup_requests
      set status = 'confirmed',
          amount_usd = ${input.amountUsd},
          provider_ref = ${input.providerRef},
          confirmed_at = now()
      where id = ${input.requestId}
    `;

    return true;
  });
}
