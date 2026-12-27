// Payment rails after the audit (P0-2): the fake USDT/BNB demo deposit addresses and the
// mock IRR gateway are GONE. The only automated rail is Telegram Stars. Everything else
// (crypto, IRR, bank, cash) is a MANUAL top-up: the user submits amount + payment
// reference (+ optional receipt URL) and an admin approves/rejects it in the admin queue;
// the ledger is credited only on admin approval (see routes/wallet.ts, adminQueues.ts).
// This module therefore only knows how to create a Stars invoice.

import {
  TelegramDeliveryError,
  classifyTelegramError,
  telegramFetch,
} from "@/lib/telegramDelivery";

export const FIRST_CHARGE_BONUS_PCT = 0.1;

/** Stars invoices expire; pre_checkout rejects payment after this. */
export const STARS_INVOICE_TTL_MS = 60 * 60 * 1000;

export async function createStarsInvoiceLink(input: {
  botToken: string;
  starsCount: number;
  payload: string; // round-tripped by Telegram; matches wallet_topup_requests.provider_ref
}): Promise<string> {
  const res = await telegramFetch(
    `https://api.telegram.org/bot${input.botToken}/createInvoiceLink`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Spinlet Wallet Top-Up",
        description: `Add ${input.starsCount} Telegram Stars to your Spinlet wallet balance`,
        payload: input.payload,
        provider_token: "", // empty for XTR (Telegram Stars)
        currency: "XTR",
        prices: [{ label: "Wallet top-up", amount: input.starsCount }],
      }),
    },
  );
  const data = (await res.json().catch(() => null)) as {
    ok: boolean;
    result?: string;
    error_code?: number;
    description?: string;
    parameters?: { retry_after?: number };
  } | null;
  if (!data?.ok || !data.result) {
    const classified = classifyTelegramError(
      data ?? { status: res.status, description: "Telegram createInvoiceLink failed" },
    );
    throw new TelegramDeliveryError({
      ...classified,
      message: `Telegram createInvoiceLink failed: ${classified.message}`,
    });
  }
  return data.result;
}
