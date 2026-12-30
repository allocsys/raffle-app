// Pure validation/binding logic for manual top-ups, Stars payments and withdrawals.
// Kept DB-free so the money-path rules are unit-testable without Postgres.
import { roundUsd } from "@/lib/economics";
import { boundedString, isHttpsUrl } from "@/lib/http";
import { parseRialAmount, MIN_WITHDRAWAL_RIAL } from "@/lib/payments/rial";

// Beta contract methods + accepted aliases, normalized to canonical values.
export const MANUAL_TOPUP_METHOD_ALIASES: Record<string, string> = {
  bank_transfer: "bank_transfer",
  bank: "bank_transfer",
  crypto: "crypto",
  crypto_usdt: "crypto_usdt",
  usdt: "crypto_usdt",
  crypto_bnb: "crypto_bnb",
  bnb: "crypto_bnb",
  irr: "irr",
  other: "other",
  manual: "other",
};
export const WITHDRAWAL_METHODS = ["manual", "bank", "crypto", "irr", "other"] as const;
export const MIN_TOPUP_USD = 1; // default; admins tune platform_settings.min_deposit_usd
export const MAX_TOPUP_USD = 100_000;
export const MIN_WITHDRAWAL_USD = 10; // Joe: USD withdrawal at least $10
export const MAX_WITHDRAWAL_USD = 100_000;
export const MIN_STARS = 1;
export const MAX_STARS = 100_000;

export interface ManualTopupInput {
  manualMethod: string;
  amountUsd: number;
  reference: string;
  receiptUrl: string | null;
}

/**
 * Manual top-up = user claims they paid out-of-band (crypto transfer, IRR/bank payment,
 * cash, ...) and submits amount + reference (+ optional receipt URL) for admin review.
 * The backend NEVER returns a deposit address or gateway URL; credit happens only when
 * an admin approves in the queue. `legacyMethod` maps old usdt/bnb/irr requests onto
 * this flow instead of the removed demo rails.
 */
export function validateManualTopup(
  body: Record<string, unknown>,
  legacyMethod?: string,
  minUsd: number = MIN_TOPUP_USD,
): { ok: true; value: ManualTopupInput } | { ok: false; error: string } {
  if (
    (body.manualMethod !== undefined &&
      body.manualMethod !== null &&
      typeof body.manualMethod !== "string") ||
    (body.method !== undefined && body.method !== null && typeof body.method !== "string")
  ) {
    return { ok: false, error: "invalid_manual_method" };
  }
  const rawMethod =
    typeof body.manualMethod === "string"
      ? body.manualMethod
      : typeof body.method === "string" && body.method !== "manual"
        ? body.method
        : (legacyMethod ?? "other");
  const currency = typeof body.currency === "string" ? body.currency.toUpperCase() : null;
  if (body.currency !== undefined && body.currency !== null && currency !== "USD") {
    return { ok: false, error: "invalid_currency" };
  }
  const manualMethod = MANUAL_TOPUP_METHOD_ALIASES[rawMethod];
  if (!manualMethod) {
    return { ok: false, error: "invalid_manual_method" };
  }
  // Item 16: no coercion -- "10"/true/"0x10" are not amounts.
  const rawAmount =
    typeof (body.amountUsd ?? body.requestedAmountUsd) === "number"
      ? ((body.amountUsd ?? body.requestedAmountUsd) as number)
      : NaN;
  if (!Number.isFinite(rawAmount) || rawAmount <= 0 || rawAmount > MAX_TOPUP_USD) {
    return { ok: false, error: "invalid_amount" };
  }
  if (rawAmount < minUsd) return { ok: false, error: "deposit_below_minimum" };
  const reference = boundedString(
    body.receiptReference ?? body.reference ?? body.referenceNote,
    200,
  );
  if (!reference) return { ok: false, error: "reference_required" };
  let receiptUrl: string | null = null;
  if (body.receiptUrl !== undefined && body.receiptUrl !== null && body.receiptUrl !== "") {
    if (typeof body.receiptUrl !== "string" || !isHttpsUrl(body.receiptUrl)) {
      return { ok: false, error: "invalid_receipt_url" };
    }
    receiptUrl = body.receiptUrl;
  }
  if (
    body.note !== undefined &&
    body.note !== null &&
    body.note !== "" &&
    !boundedString(body.note, 500)
  ) {
    return { ok: false, error: "invalid_note" };
  }
  return {
    ok: true,
    value: { manualMethod, amountUsd: roundUsd(rawAmount), reference, receiptUrl },
  };
}

export function validateStarsAmount(
  raw: unknown,
): { ok: true; stars: number } | { ok: false; error: string } {
  // Item 16: amount is required (no silent 100-star fallback) and must be a
  // JSON integer number, never a coerced string/boolean.
  const stars = typeof raw === "number" ? raw : NaN;
  if (!Number.isInteger(stars) || stars < MIN_STARS || stars > MAX_STARS) {
    return { ok: false, error: "invalid_stars_amount" };
  }
  return { ok: true, stars };
}

export interface StarsPaymentFacts {
  payerTelegramId: number | undefined;
  currency: string;
  totalAmount: number;
}
export interface StarsRequestFacts {
  userId: string; // bigint as string
  requestedStars: number | null;
  status: string;
}

/** Bind a successful_payment / pre_checkout_query to its request: payer, currency, amount. */
export function validateStarsBinding(
  payment: StarsPaymentFacts,
  request: StarsRequestFacts,
): { ok: true } | { ok: false; error: string } {
  if (request.status !== "pending") return { ok: false, error: "request_not_pending" };
  if (payment.currency !== "XTR") return { ok: false, error: "wrong_currency" };
  if (payment.payerTelegramId === undefined || String(payment.payerTelegramId) !== request.userId) {
    return { ok: false, error: "payer_mismatch" };
  }
  if (request.requestedStars === null || payment.totalAmount !== request.requestedStars) {
    return { ok: false, error: "amount_mismatch" };
  }
  return { ok: true };
}

export interface WithdrawalInput {
  amountUsd: number;
  method: string;
  destination: string;
  note: string | null;
}

export function validateWithdrawal(
  body: Record<string, unknown>,
): { ok: true; value: WithdrawalInput } | { ok: false; error: string } {
  const rawAmount = typeof body.amountUsd === "number" ? body.amountUsd : NaN;
  if (
    !Number.isFinite(rawAmount) ||
    rawAmount < MIN_WITHDRAWAL_USD ||
    rawAmount > MAX_WITHDRAWAL_USD
  ) {
    return { ok: false, error: "invalid_amount" };
  }
  const currency = typeof body.currency === "string" ? body.currency.toUpperCase() : null;
  if (body.currency !== undefined && body.currency !== null && currency !== "USD") {
    return { ok: false, error: "invalid_currency" };
  }
  if (body.method !== undefined && body.method !== null && typeof body.method !== "string") {
    return { ok: false, error: "invalid_method" };
  }
  const method = typeof body.method === "string" ? body.method : "manual";
  if (!(WITHDRAWAL_METHODS as readonly string[]).includes(method)) {
    return { ok: false, error: "invalid_method" };
  }
  const destination = boundedString(body.destination, 500);
  if (!destination) return { ok: false, error: "destination_required" };
  const note = body.note === undefined || body.note === null ? null : boundedString(body.note, 500);
  if (body.note !== undefined && body.note !== null && body.note !== "" && !note) {
    return { ok: false, error: "invalid_note" };
  }
  return { ok: true, value: { amountUsd: roundUsd(rawAmount), method, destination, note } };
}

export interface RialTopupInput {
  amountRial: bigint;
  reference: string;
  receiptUrl: string | null;
  note: string | null;
}

/**
 * Rial top-up: { method: "irr", amountRial, receiptReference, note? } with
 * amountToman alias (x10; both present must agree). Rate is locked by the route
 * at submission; this validator only checks shape/bounds.
 */
export function validateRialTopup(
  body: Record<string, unknown>,
): { ok: true; value: RialTopupInput } | { ok: false; error: string } {
  const currency = typeof body.currency === "string" ? body.currency.toUpperCase() : null;
  if (currency !== null && currency !== "IRR") return { ok: false, error: "invalid_currency" };
  const method = typeof body.method === "string" ? body.method : null;
  const manualMethod = typeof body.manualMethod === "string" ? body.manualMethod : null;
  if (method !== "irr" && manualMethod !== "irr") {
    return { ok: false, error: "invalid_method" };
  }
  const amount = parseRialAmount(body);
  if (!amount.ok) return amount;
  const reference = boundedString(
    body.receiptReference ?? body.reference ?? body.referenceNote,
    200,
  );
  if (!reference) return { ok: false, error: "reference_required" };
  let receiptUrl: string | null = null;
  if (body.receiptUrl !== undefined && body.receiptUrl !== null && body.receiptUrl !== "") {
    if (typeof body.receiptUrl !== "string" || !isHttpsUrl(body.receiptUrl)) {
      return { ok: false, error: "invalid_receipt_url" };
    }
    receiptUrl = body.receiptUrl;
  }
  const note = body.note === undefined || body.note === null ? null : boundedString(body.note, 500);
  if (body.note !== undefined && body.note !== null && body.note !== "" && !note) {
    return { ok: false, error: "invalid_note" };
  }
  return { ok: true, value: { amountRial: amount.amountRial, reference, receiptUrl, note } };
}

export interface RialWithdrawalInput {
  amountRial: bigint;
  destination: string;
  note: string | null;
}

/**
 * Rial withdrawal: { currency: "IRR", amountRial, method: "irr", destination,
 * note?, idempotencyKey? } with amountToman alias. Rate locked by the route at
 * request time; USD hold is ceiled to the cent there.
 */
export function validateRialWithdrawal(
  body: Record<string, unknown>,
): { ok: true; value: RialWithdrawalInput } | { ok: false; error: string } {
  const currency = typeof body.currency === "string" ? body.currency.toUpperCase() : null;
  if (currency !== null && currency !== "IRR") return { ok: false, error: "invalid_currency" };
  const method = typeof body.method === "string" ? body.method : "irr";
  if (method !== "irr") return { ok: false, error: "invalid_method" };
  const amount = parseRialAmount(body, MIN_WITHDRAWAL_RIAL);
  if (!amount.ok) return amount;
  const destination = boundedString(body.destination, 500);
  if (!destination) return { ok: false, error: "destination_required" };
  const note = body.note === undefined || body.note === null ? null : boundedString(body.note, 500);
  if (body.note !== undefined && body.note !== null && body.note !== "" && !note) {
    return { ok: false, error: "invalid_note" };
  }
  return { ok: true, value: { amountRial: amount.amountRial, destination, note } };
}

/** Withdrawal state machine: pending -> paid | rejected. Terminal states never move. */
export function canTransitionWithdrawal(from: string, to: "paid" | "rejected"): boolean {
  return from === "pending" && (to === "paid" || to === "rejected");
}

/** Manual top-up state machine: pending -> confirmed | rejected | expired. */
export function canTransitionTopup(
  from: string,
  to: "confirmed" | "rejected" | "expired",
): boolean {
  return from === "pending" && ["confirmed", "rejected", "expired"].includes(to);
}
