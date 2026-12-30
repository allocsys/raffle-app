// Rial (IRR) conversion with a rate LOCKED at submission/request time (Joe's rule:
// the rate is fixed at deposit/request, never fluid afterwards). Single USD ledger:
// rial amounts are converted to USD once, at the locked admin rate
// platform_settings.usd_to_toman_rate (toman per USD; 1 toman = 10 rial).
//
// Rounding (documented contract):
//  - Top-up credit:  quoted USD = floor(amountRial / 10 / rate) to the cent.
//    Flooring means the platform never credits more USD than the rial paid for.
//  - Withdrawal hold: USD held = ceil(amountRial / 10 / rate) to the cent.
//    Ceiling means the hold always fully covers the exact rial paid out.
// All math is BigInt rational arithmetic on the decimal rate string exactly as
// stored in Postgres numeric(12,2); no float ever touches a rial amount or rate.

export const MIN_AMOUNT_RIAL = 100_000n; // hard floor only; the deposit minimum is platform_settings.min_deposit_toman
export const MIN_WITHDRAWAL_RIAL = 10_000_000n; // minimum withdrawal: 1,000,000 toman
export const MAX_AMOUNT_RIAL = 1_000_000_000_000n; // 10^12 rial
/** numeric(12,2) capacity in cents: 9,999,999,999.99 USD. */
export const MAX_USD_CENTS = 999_999_999_999n;

export interface DecimalRate {
  /** rate = numerator / denominator (toman per USD), both positive. */
  numerator: bigint;
  denominator: bigint;
  /** Canonical decimal string as stored (trimmed), for DB write-back. */
  text: string;
}

/** Parse a positive decimal (DB numeric string or JSON number) into a rational. */
export function parseDecimalRate(raw: unknown): DecimalRate | null {
  const text = typeof raw === "number" ? String(raw) : typeof raw === "string" ? raw.trim() : "";
  const match = /^(\d+)(?:\.(\d+))?$/.exec(text);
  if (!match) return null;
  const intPart = match[1] ?? "0";
  const fracPart = match[2] ?? "";
  if (fracPart.length > 6) return null; // settings column is numeric(12,2); be generous, not absurd
  const numerator = BigInt(intPart + fracPart);
  if (numerator <= 0n) return null;
  const denominator = 10n ** BigInt(fracPart.length);
  // Admin settings bound (adminSettings.ts): rate <= 100,000,000 toman per USD.
  if (numerator > 100_000_000n * denominator) return null;
  return { numerator, denominator, text };
}

/**
 * USD cents for a rial amount at a locked rate.
 * cents = amountRial / 10 (toman) / rate * 100 = amountRial * 10 / rate.
 */
export function rialToUsdCents(
  amountRial: bigint,
  rate: DecimalRate,
  rounding: "floor" | "ceil",
): bigint {
  const scaledNumerator = amountRial * 10n * rate.denominator;
  const quotient = scaledNumerator / rate.numerator;
  const remainder = scaledNumerator % rate.numerator;
  if (rounding === "ceil" && remainder !== 0n) return quotient + 1n;
  return quotient;
}

/** Cents -> exact decimal string for numeric(12,2) columns ("123.45"). */
export function centsToUsdString(cents: bigint): string {
  const sign = cents < 0n ? "-" : "";
  const abs = cents < 0n ? -cents : cents;
  return `${sign}${abs / 100n}.${String(abs % 100n).padStart(2, "0")}`;
}

/** Cents -> JSON number. Safe: cents are capped at MAX_USD_CENTS (< 2^53). */
export function centsToUsdNumber(cents: bigint): number {
  return Number(cents) / 100;
}

/** Parse a USD decimal string (ledger sum / numeric column) into exact cents. */
export function usdStringToCents(raw: string): bigint | null {
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(raw.trim());
  if (!match) return null;
  const cents = BigInt(match[2] ?? "0") * 100n + BigInt((match[3] ?? "").padEnd(2, "0") || "0");
  return match[1] === "-" ? -cents : cents;
}

export interface RialQuote {
  amountRial: bigint;
  /** amountRial / 10; may carry one decimal place (rial not divisible by 10). */
  amountToman: number;
  lockedRateTomanPerUsd: number;
  usdCents: bigint;
  usd: number;
  usdText: string;
}

function makeQuote(amountRial: bigint, rate: DecimalRate, rounding: "floor" | "ceil"): RialQuote {
  const usdCents = rialToUsdCents(amountRial, rate, rounding);
  return {
    amountRial,
    amountToman: Number(amountRial) / 10,
    lockedRateTomanPerUsd: Number(rate.text),
    usdCents,
    usd: centsToUsdNumber(usdCents),
    usdText: centsToUsdString(usdCents),
  };
}

/** Top-up quote: USD credit floored to the cent at the locked rate. */
export function quoteRialTopup(amountRial: bigint, rate: DecimalRate): RialQuote {
  return makeQuote(amountRial, rate, "floor");
}

/** Withdrawal hold: USD held ceiled to the cent at the locked rate. */
export function holdRialWithdrawal(amountRial: bigint, rate: DecimalRate): RialQuote {
  return makeQuote(amountRial, rate, "ceil");
}

/**
 * Parse an integer rial amount from JSON (number or digit string).
 * Returns null for non-integers, floats with fractions, unsafe numbers, junk.
 */
export function parseIntegerRial(raw: unknown): bigint | null {
  if (typeof raw === "number") {
    if (!Number.isSafeInteger(raw)) return null;
    return BigInt(raw);
  }
  if (typeof raw === "string" && /^\d+$/.test(raw.trim())) {
    return BigInt(raw.trim());
  }
  return null;
}

/**
 * Parse a toman amount (number or decimal string, at most 1 decimal place so it
 * converts to whole rial) into rial. amountToman * 10 = amountRial.
 */
export function parseTomanToRial(raw: unknown): bigint | null {
  const text = typeof raw === "number" ? String(raw) : typeof raw === "string" ? raw.trim() : "";
  const match = /^(\d+)(?:\.(\d))?$/.exec(text);
  if (!match) return null;
  return BigInt(match[1] ?? "0") * 10n + BigInt(match[2] ?? "0");
}

export type RialAmountParse = { ok: true; amountRial: bigint } | { ok: false; error: string };

/**
 * Resolve { amountRial?, amountToman? }: at least one required, both must agree
 * exactly when both present, integer rial within [10,000, 10^12].
 */
export function parseRialAmount(
  body: Record<string, unknown>,
  minRial: bigint = MIN_AMOUNT_RIAL,
): RialAmountParse {
  const hasRial = body.amountRial !== undefined && body.amountRial !== null;
  const hasToman = body.amountToman !== undefined && body.amountToman !== null;
  if (!hasRial && !hasToman) return { ok: false, error: "amount_rial_required" };
  const fromRial = hasRial ? parseIntegerRial(body.amountRial) : null;
  if (hasRial && fromRial === null) return { ok: false, error: "invalid_amount_rial" };
  const fromToman = hasToman ? parseTomanToRial(body.amountToman) : null;
  if (hasToman && fromToman === null) return { ok: false, error: "invalid_amount_toman" };
  if (fromRial !== null && fromToman !== null && fromRial !== fromToman) {
    return { ok: false, error: "amount_rial_toman_mismatch" };
  }
  const amountRial = (fromRial ?? fromToman) as bigint;
  if (amountRial < minRial || amountRial > MAX_AMOUNT_RIAL) {
    return { ok: false, error: "amount_rial_out_of_bounds" };
  }
  return { ok: true, amountRial };
}

/** True when a top-up body is a rial top-up (vs legacy USD manual with method irr). */
export function isRialTopupBody(body: Record<string, unknown>): boolean {
  const currency = typeof body.currency === "string" ? body.currency.toUpperCase() : null;
  const hasRialAmount =
    (body.amountRial !== undefined && body.amountRial !== null) ||
    (body.amountToman !== undefined && body.amountToman !== null);
  return currency === "IRR" || hasRialAmount;
}

/** True when a withdrawal body is a rial withdrawal (vs USD, incl. legacy method irr). */
export function isRialWithdrawalBody(body: Record<string, unknown>): boolean {
  const currency = typeof body.currency === "string" ? body.currency.toUpperCase() : null;
  const hasRialAmount =
    (body.amountRial !== undefined && body.amountRial !== null) ||
    (body.amountToman !== undefined && body.amountToman !== null);
  return currency === "IRR" || hasRialAmount;
}
