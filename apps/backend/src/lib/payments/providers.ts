import type { WalletTopupRequestRow } from "@/lib/db/types";

export interface CreateRequestInput {
  userId: string;
  requestedAmount?: number;
  gateway?: string;
}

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
  createRequest(input) {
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
  checkConfirmation(request) {
    // Stub: on-chain confirmation polling for USDT top-ups (plan.md Payments — Wallet
    // Top-Up: USDT/TRC20). Not yet implemented — needs a chosen chain-data provider,
    // which is out of scope for this scaffold pass.
    return { confirmed: false };
  },
};

export const bnbProvider: TopupProvider = {
  createRequest(input) {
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
  checkConfirmation(request) {
    // Stub: on-chain confirmation polling for BNB top-ups (plan.md Payments — Wallet
    // Top-Up: BNB/BEP20). Not yet implemented — needs a chosen chain-data provider,
    // which is out of scope for this scaffold pass.
    return { confirmed: false };
  },
};

// Telegram Stars provider — plan.md identifies this as needing no external gateway
// (Telegram Bot API sendInvoice / successful_payment) and is the natural first one to make real later.
export const starsProvider: TopupProvider = {
  createRequest(input) {
    const starsCount = input.requestedAmount ?? 100;
    return {
      clientDetails: {
        invoiceUrl: `https://t.me/\$bot?start=stars_${starsCount}`,
        starsCount,
      },
      requestedAmount: starsCount,
      providerRef: `stars_invoice_${crypto.randomUUID()}`,
    };
  },
  checkConfirmation(request) {
    // Stub: Telegram Stars successful_payment webhook / check API integration not yet implemented.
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
    checkConfirmation(request) {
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
