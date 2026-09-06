import type { WalletTopupRequestRow } from "@/lib/db/types";

// Placeholder pending an admin-configurable platform setting (see plan.md Admin Panel --
// Platform-wide settings for the precedent: usd_to_toman_rate/default_margin_pct live there,
// not as code constants -- this should eventually move to platform_settings the same way).
// Single source of truth so apps/backend/src/api/routes/wallet.ts and
// apps/backend/src/queues/consumer.ts can't drift out of sync with two separately-hardcoded copies.
export const FIRST_CHARGE_BONUS_PCT = 0.10;

export interface CreateRequestInput {
  userId: number; // Telegram.WebApp.initDataUnsafe.user.id -- TelegramWebAppUser.id is `number`, distinct
  // from WalletTopupRequestRow.user_id, which is `string` because postgres.js returns bigint columns as strings.
  requestedAmount?: number;
  gateway?: string;
  // Only starsProvider needs this (to call Telegram's createInvoiceLink Bot API method).
  // Threaded through from the route handler's c.env.BOT_TOKEN rather than widening TopupProvider
  // itself to take an env/context param -- every other provider ignores it.
  botToken?: string;
}

// Placeholder pending an admin-configurable platform setting, same precedent as
// FIRST_CHARGE_BONUS_PCT above and usd_to_toman_rate in platform_settings (plan.md Admin Panel).
// Telegram doesn't publish an official USD-per-Star rate (it varies by region/platform cut), so
// this is a rough placeholder, not a sourced figure -- tracked as an open question in plan.md.
// Needed here so real Stars confirmations (see bot.ts's successful_payment handler) can actually
// credit a wallet in USD; do not treat this number as authoritative.
export const STARS_TO_USD_RATE = 0.015;

export interface CreateRequestResult {
  clientDetails: Record<string, unknown>;
  requestedAmount: number | null;
  providerRef: string | null;
  amountUsd?: number | null;
}

export interface CheckConfirmationResult {
  confirmed: boolean;
  amountUsd?: number;
  providerRef?: string;
}

export interface TopupProvider {
  createRequest(input: CreateRequestInput): Promise<CreateRequestResult> | CreateRequestResult;
  checkConfirmation(request: WalletTopupRequestRow): Promise<CheckConfirmationResult> | CheckConfirmationResult;
}

// Crypto providers (USDT / BNB) — reuse hardcoded demo addresses from apps/miniapp/src/screens/TopUpDetail.tsx
export const usdtProvider: TopupProvider = {
  createRequest(_input) {
    return {
      clientDetails: {
        depositAddress: "TXn9pQ2vK8mR4sYbW7cL1dZeH6fJ3gN5aP",
        network: "TRC20",
        asset: "USDT",
      },
      requestedAmount: null,
      providerRef: null,
    };
  },
  checkConfirmation(_request) {
    // Stub: on-chain confirmation polling for USDT top-ups (plan.md Payments — Wallet
    // Top-Up: USDT/TRC20). Not yet implemented — needs a chosen chain-data provider,
    // which is out of scope for this scaffold pass.
    return { confirmed: false };
  },
};

export const bnbProvider: TopupProvider = {
  createRequest(_input) {
    return {
      clientDetails: {
        depositAddress: "0x8f2a1c6b4e9d3a7f5c1b0e8d2a4f6c9b1e3d5a7f",
        network: "BEP20",
        asset: "BNB",
      },
      requestedAmount: null,
      providerRef: null,
    };
  },
  checkConfirmation(_request) {
    // Stub: on-chain confirmation polling for BNB top-ups (plan.md Payments — Wallet
    // Top-Up: BNB/BEP20). Not yet implemented — needs a chosen chain-data provider,
    // which is out of scope for this scaffold pass.
    return { confirmed: false };
  },
};

// Telegram Stars provider — plan.md identifies this as needing no external gateway (Telegram Bot
// API createInvoiceLink / successful_payment) and is the first provider made real (see bot.ts's
// pre_checkout_query and successful_payment handlers for the confirmation half of this flow).
export const starsProvider: TopupProvider = {
  async createRequest(input) {
    const starsCount = Math.max(1, Math.round(input.requestedAmount ?? 100));
    // Generated up front (before the wallet_topup_requests row exists -- wallet.ts inserts the
    // row using this returned providerRef, only after createRequest returns) so it can double as
    // the invoice's payload: the only value Telegram round-trips back to us unchanged in both
    // pre_checkout_query and successful_payment, letting bot.ts match the payment back to this
    // specific request via `provider_ref`.
    const providerRef = `stars_${crypto.randomUUID()}`;

    if (!input.botToken) {
      throw new Error("starsProvider.createRequest requires botToken");
    }

    // https://core.telegram.org/bots/api#createinvoicelink -- currency "XTR" (Telegram Stars) is
    // the one case where `provider_token` is the empty string (no external payment provider) and
    // `prices[].amount` is the literal Stars count, not a smallest-currency-unit multiple like
    // real currencies use.
    const res = await fetch(`https://api.telegram.org/bot${input.botToken}/createInvoiceLink`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Raffle Wallet Top-Up",
        description: `Add ${starsCount} Telegram Stars to your Raffle wallet balance`,
        payload: providerRef,
        provider_token: "",
        currency: "XTR",
        prices: [{ label: "Wallet top-up", amount: starsCount }],
      }),
    });

    const data = (await res.json()) as { ok: boolean; result?: string; description?: string };
    if (!data.ok || !data.result) {
      throw new Error(`Telegram createInvoiceLink failed: ${data.description ?? "unknown error"}`);
    }

    return {
      clientDetails: {
        invoiceUrl: data.result,
        starsCount,
      },
      requestedAmount: starsCount,
      providerRef,
    };
  },
  checkConfirmation(_request) {
    // Real Stars confirmation arrives via the bot's successful_payment webhook (bot.ts), which
    // calls applyTopupConfirmation directly and sets this row to 'confirmed' synchronously --
    // there is no Telegram Bot API endpoint to poll a Stars payment's status after the fact.
    // consumer.ts's poll_payment_confirmation guards on status === 'pending' before ever calling
    // this, so by the time this runs the webhook hasn't resolved it yet; always reporting
    // unconfirmed here just keeps the existing re-enqueue retry loop as a harmless no-op safety
    // net until the webhook does its job.
    return { confirmed: false };
  },
};

// IRR gateway provider — parameterized by gateway id ('zarinpal' / 'idpay' / 'zibpay').
// Plan.md's Compliance section calls out sanctions/legal review as a prerequisite before IRR gateways can go live for real.
export function getIrrProvider(gatewayId: string): TopupProvider {
  return {
    createRequest(input) {
      const toman = input.requestedAmount ?? 500000;
      return {
        clientDetails: {
          redirectUrl: `https://gateway.${gatewayId}.mock/pay/${crypto.randomUUID()}`,
          tomanAmount: toman,
          gateway: gatewayId,
        },
        requestedAmount: toman,
        providerRef: `${gatewayId}_ref_${crypto.randomUUID()}`,
      };
    },
    checkConfirmation(_request) {
      // Stub: IRR gateway payment verification API integration (e.g. ZarinPal verify request)
      // not yet implemented. Compliance note: sanctions/legal review is a prerequisite per plan.md.
      return { confirmed: false };
    },
  };
}

export function getProvider(method: string, gateway?: string): TopupProvider {
  switch (method) {
    case "usdt":
      return usdtProvider;
    case "bnb":
      return bnbProvider;
    case "stars":
      return starsProvider;
    case "irr":
      return getIrrProvider(gateway ?? "zarinpal");
    default:
      throw new Error(`Unknown top-up method: ${method}`);
  }
}
