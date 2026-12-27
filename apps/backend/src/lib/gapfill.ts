// Pure gap-fill logic (DB-free, unit-tested): KYC age gate, Stars quote,
// payment/support config validation, responsible-play limits, watchlist alerts.
import { roundUsd } from "@/lib/economics";
import { isHttpsUrl } from "@/lib/http";

// ---------------------------------------------------------------- KYC age gate

export const MIN_KYC_AGE_YEARS = 18;

/**
 * Validate an optional KYC dateOfBirth ("YYYY-MM-DD", UTC calendar date).
 * Absent/empty is fine (KYC is optional and never blocks buying). A supplied DOB
 * must be a real calendar date, not in the future, age <= 120, and at least 18:
 * someone whose 18th birthday is today (UTC) passes; one day younger is rejected
 * with "under_18". Feb 29 birthdays turn 18 on Mar 1 of a non-leap year.
 */
export function validateDateOfBirth(
  raw: unknown,
  now: Date = new Date(),
): { ok: true; dateOfBirth: string | null } | { ok: false; error: string } {
  if (raw === undefined || raw === null || raw === "") return { ok: true, dateOfBirth: null };
  if (typeof raw !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    return { ok: false, error: "invalid_date_of_birth" };
  }
  const [y = 0, m = 0, d = 0] = raw.split("-").map(Number);
  const dob = new Date(Date.UTC(y, m - 1, d));
  // Reject impossible dates that Date.UTC would roll over (e.g. 2026-02-30).
  if (dob.getUTCFullYear() !== y || dob.getUTCMonth() !== m - 1 || dob.getUTCDate() !== d) {
    return { ok: false, error: "invalid_date_of_birth" };
  }
  const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  if (dob.getTime() > todayUtc) return { ok: false, error: "invalid_date_of_birth" };
  const age120Cutoff = Date.UTC(now.getUTCFullYear() - 120, now.getUTCMonth(), now.getUTCDate());
  if (dob.getTime() < age120Cutoff) return { ok: false, error: "invalid_date_of_birth" };
  const eighteenthBirthday = Date.UTC(y + MIN_KYC_AGE_YEARS, m - 1, d);
  if (eighteenthBirthday > todayUtc) return { ok: false, error: "under_18" };
  return { ok: true, dateOfBirth: raw };
}

// ---------------------------------------------------------------- Stars quote

/** How long a quote-only response is presented as fresh. Indicative only. */
export const STARS_QUOTE_TTL_MS = 5 * 60 * 1000;

export interface StarsQuote {
  amountStars: number;
  quotedAmountUsd: number;
  starsToUsdRate: number;
  /** Quote-only calls create no invoice and lock nothing; the rate that counts is
   *  the one locked when the user confirms and the invoice is created. */
  indicative: true;
  expiresAt: number;
}

export function quoteStars(
  amountStars: number,
  starsToUsdRate: number,
  now: number = Date.now(),
): StarsQuote {
  return {
    amountStars,
    quotedAmountUsd: roundUsd(amountStars * starsToUsdRate),
    starsToUsdRate,
    indicative: true,
    expiresAt: now + STARS_QUOTE_TTL_MS,
  };
}

// ------------------------------------------------------- payment/support config

export const PAYMENT_INSTRUCTION_METHODS = [
  "bank_transfer",
  "crypto",
  "crypto_usdt",
  "crypto_bnb",
  "irr",
  "other",
] as const;
export type PaymentInstructionMethod = (typeof PAYMENT_INSTRUCTION_METHODS)[number];

const PAYMENT_METHOD_ALIASES: Record<string, PaymentInstructionMethod> = {
  bank_transfer: "bank_transfer",
  bank: "bank_transfer",
  crypto: "crypto",
  crypto_usdt: "crypto_usdt",
  usdt: "crypto_usdt",
  crypto_bnb: "crypto_bnb",
  bnb: "crypto_bnb",
  irr: "irr",
  rial: "irr",
  toman: "irr",
  other: "other",
  manual: "other",
};

export const MAX_PAYMENT_INSTRUCTION_LENGTH = 2000;

export type PaymentInstructions = Partial<Record<PaymentInstructionMethod, string>>;

export interface PaymentConfig {
  paymentInstructions: PaymentInstructions;
  supportUrl: string | null;
  supportUsername: string | null;
  termsUrl: string | null;
}

export const EMPTY_PAYMENT_CONFIG: PaymentConfig = {
  paymentInstructions: {},
  supportUrl: null,
  supportUsername: null,
  termsUrl: null,
};

/** Normalise stored JSON (unknown shape from DB) to canonical methods, dropping junk. */
export function normalizePaymentInstructions(raw: unknown): PaymentInstructions {
  const out: PaymentInstructions = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const method = PAYMENT_METHOD_ALIASES[key];
    if (!method || typeof value !== "string") continue;
    const trimmed = value.trim();
    if (trimmed && trimmed.length <= MAX_PAYMENT_INSTRUCTION_LENGTH) out[method] = trimmed;
  }
  return out;
}

export function paymentConfigFromRow(row: {
  payment_instructions?: unknown;
  support_url?: string | null;
  support_username?: string | null;
  terms_url?: string | null;
}): PaymentConfig {
  return {
    paymentInstructions: normalizePaymentInstructions(row.payment_instructions),
    supportUrl: row.support_url ?? null,
    supportUsername: row.support_username ?? null,
    termsUrl: row.terms_url ?? null,
  };
}

/** Public shape: every canonical method present, null until an admin sets it. */
export function toPaymentConfigResponse(config: PaymentConfig) {
  const instructions: Record<PaymentInstructionMethod, string | null> = {
    bank_transfer: null,
    crypto: null,
    crypto_usdt: null,
    crypto_bnb: null,
    irr: null,
    other: null,
  };
  for (const method of PAYMENT_INSTRUCTION_METHODS) {
    instructions[method] = config.paymentInstructions[method] ?? null;
  }
  return {
    paymentInstructions: instructions,
    supportUrl: config.supportUrl,
    supportUsername: config.supportUsername,
    supportTelegramUrl: config.supportUsername ? `https://t.me/${config.supportUsername}` : null,
    termsUrl: config.termsUrl,
  };
}

function parseOptionalHttpsUrl(
  raw: unknown,
): { ok: true; value: string | null | undefined } | { ok: false } {
  if (raw === undefined) return { ok: true, value: undefined };
  if (raw === null || raw === "") return { ok: true, value: null };
  if (typeof raw !== "string" || !isHttpsUrl(raw.trim())) return { ok: false };
  return { ok: true, value: raw.trim() };
}

export function parseSupportUsername(
  raw: unknown,
): { ok: true; value: string | null | undefined } | { ok: false } {
  if (raw === undefined) return { ok: true, value: undefined };
  if (raw === null || raw === "") return { ok: true, value: null };
  if (typeof raw !== "string") return { ok: false };
  const username = raw.trim().replace(/^@/, "");
  // Telegram usernames: 5-32 chars, letters/digits/underscore, start with a letter.
  if (!/^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(username)) return { ok: false };
  return { ok: true, value: username };
}

/**
 * Validate a partial admin payment-config update against the current config.
 * Unknown top-level keys and unknown instruction methods are rejected; empty
 * string / null clears a field. At least one recognised field must be present.
 */
export function parsePaymentConfigUpdate(
  body: Record<string, unknown>,
  current: PaymentConfig,
): { ok: true; value: PaymentConfig; changedFields: string[] } | { ok: false; error: string } {
  const allowed = new Set([
    "paymentInstructions",
    "supportUrl",
    "supportUsername",
    "supportTelegramUsername",
    "termsUrl",
  ]);
  for (const key of Object.keys(body)) {
    if (!allowed.has(key)) return { ok: false, error: "invalid_payment_config" };
  }
  const next: PaymentConfig = {
    paymentInstructions: { ...current.paymentInstructions },
    supportUrl: current.supportUrl,
    supportUsername: current.supportUsername,
    termsUrl: current.termsUrl,
  };
  const changedFields: string[] = [];

  if (body.paymentInstructions !== undefined) {
    const raw = body.paymentInstructions;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { ok: false, error: "invalid_payment_instructions" };
    }
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
      const method = PAYMENT_METHOD_ALIASES[key];
      if (!method) return { ok: false, error: "invalid_payment_method" };
      if (value === null || value === "") {
        delete next.paymentInstructions[method];
      } else if (
        typeof value === "string" &&
        value.trim().length <= MAX_PAYMENT_INSTRUCTION_LENGTH &&
        value.trim()
      ) {
        next.paymentInstructions[method] = value.trim();
      } else {
        return { ok: false, error: "invalid_payment_instructions" };
      }
      changedFields.push(`paymentInstructions.${method}`);
    }
    if (Object.keys(raw as Record<string, unknown>).length === 0) {
      return { ok: false, error: "invalid_payment_instructions" };
    }
  }

  const supportUrl = parseOptionalHttpsUrl(body.supportUrl);
  if (!supportUrl.ok) return { ok: false, error: "invalid_support_url" };
  if (supportUrl.value !== undefined) {
    next.supportUrl = supportUrl.value;
    changedFields.push("supportUrl");
  }
  const termsUrl = parseOptionalHttpsUrl(body.termsUrl);
  if (!termsUrl.ok) return { ok: false, error: "invalid_terms_url" };
  if (termsUrl.value !== undefined) {
    next.termsUrl = termsUrl.value;
    changedFields.push("termsUrl");
  }
  const username = parseSupportUsername(
    "supportUsername" in body ? body.supportUsername : body.supportTelegramUsername,
  );
  if (!username.ok) return { ok: false, error: "invalid_support_username" };
  if (username.value !== undefined) {
    next.supportUsername = username.value;
    changedFields.push("supportUsername");
  }

  if (changedFields.length === 0) return { ok: false, error: "invalid_payment_config" };
  return { ok: true, value: next, changedFields };
}

// ------------------------------------------------------- responsible-play limits

export const MAX_DAILY_LIMIT_USD = 100_000;

export interface UserLimits {
  dailyDepositLimitUsd: number | null;
  dailyTicketSpendLimitUsd: number | null;
}

function parseLimitValue(
  raw: unknown,
): { ok: true; value: number | null | undefined } | { ok: false } {
  if (raw === undefined) return { ok: true, value: undefined };
  if (raw === null || raw === 0) return { ok: true, value: null };
  // Item 16: limits are JSON numbers; "25"/true are rejected, not coerced.
  const amount = typeof raw === "number" ? raw : NaN;
  if (!Number.isFinite(amount) || amount <= 0 || amount > MAX_DAILY_LIMIT_USD) return { ok: false };
  const rounded = roundUsd(amount);
  if (rounded <= 0) return { ok: false };
  return { ok: true, value: rounded };
}

/**
 * Partial limits update. 0/null clears a limit (no limit). Lowering a limit below
 * today's usage is allowed; it simply blocks further deposits/purchases today.
 */
export function parseLimitsUpdate(
  body: Record<string, unknown>,
  current: UserLimits,
): { ok: true; value: UserLimits } | { ok: false; error: string } {
  const allowed = new Set([
    "dailyDepositLimitUsd",
    "dailyTicketSpendLimitUsd",
    "depositLimitUsd",
    "ticketSpendLimitUsd",
  ]);
  for (const key of Object.keys(body)) {
    if (!allowed.has(key)) return { ok: false, error: "invalid_limits" };
  }
  const deposit = parseLimitValue(
    "dailyDepositLimitUsd" in body ? body.dailyDepositLimitUsd : body.depositLimitUsd,
  );
  if (!deposit.ok) return { ok: false, error: "invalid_deposit_limit" };
  const spend = parseLimitValue(
    "dailyTicketSpendLimitUsd" in body ? body.dailyTicketSpendLimitUsd : body.ticketSpendLimitUsd,
  );
  if (!spend.ok) return { ok: false, error: "invalid_ticket_spend_limit" };
  if (deposit.value === undefined && spend.value === undefined) {
    return { ok: false, error: "invalid_limits" };
  }
  return {
    ok: true,
    value: {
      dailyDepositLimitUsd:
        deposit.value === undefined ? current.dailyDepositLimitUsd : deposit.value,
      dailyTicketSpendLimitUsd:
        spend.value === undefined ? current.dailyTicketSpendLimitUsd : spend.value,
    },
  };
}

/** UTC day window containing `now`: [start, nextStart). Limits reset at UTC midnight. */
export function utcDayWindow(now: Date = new Date()): { start: Date; nextStart: Date } {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  return { start, nextStart: new Date(start.getTime() + 24 * 3600 * 1000) };
}

/** Would adding `amountUsd` to today's usage breach the limit? Null limit = never. */
export function exceedsDailyLimit(
  limitUsd: number | null,
  usedTodayUsd: number,
  amountUsd: number,
): boolean {
  if (limitUsd === null) return false;
  // Compare in cents to avoid float dust at the boundary (exactly-at-limit is allowed).
  return Math.round(usedTodayUsd * 100) + Math.round(amountUsd * 100) > Math.round(limitUsd * 100);
}

export function remainingDailyLimit(limitUsd: number | null, usedTodayUsd: number): number | null {
  if (limitUsd === null) return null;
  return Math.max(0, roundUsd(limitUsd - usedTodayUsd));
}

// ------------------------------------------------------------ watchlist alerts

export type WatchlistAlertKind = "ending_soon" | "almost_full";

/** Ending-soon window: final hour before ends_at. */
export const ENDING_SOON_WINDOW_MS = 60 * 60 * 1000;
/** Almost-full: tickets_sold at/above 90% of the reroll threshold (required count). */
export const ALMOST_FULL_THRESHOLD_RATIO = 0.9;

export interface WatchlistAlertItemFacts {
  status: string;
  isPaused: boolean;
  startsAt: Date | string | null;
  endsAt: Date | string;
  ticketsSold: number;
  rerollThreshold: number;
}

/**
 * Which watchlist alerts an item currently qualifies for. Only live items count
 * (open, unpaused, already started, not yet ended). Almost-full stops applying
 * once the threshold is reached (the draw outcome is then decided, and the
 * ending-soon alert still covers the deadline).
 */
export function watchlistAlertKinds(
  item: WatchlistAlertItemFacts,
  now: Date = new Date(),
): WatchlistAlertKind[] {
  if (item.status !== "open" || item.isPaused) return [];
  const endsAt = new Date(item.endsAt).getTime();
  if (Number.isNaN(endsAt) || endsAt <= now.getTime()) return [];
  if (item.startsAt && new Date(item.startsAt).getTime() > now.getTime()) return [];
  const kinds: WatchlistAlertKind[] = [];
  if (endsAt - now.getTime() <= ENDING_SOON_WINDOW_MS) kinds.push("ending_soon");
  if (
    item.rerollThreshold > 0 &&
    item.ticketsSold >= Math.ceil(item.rerollThreshold * ALMOST_FULL_THRESHOLD_RATIO) &&
    item.ticketsSold < item.rerollThreshold
  ) {
    kinds.push("almost_full");
  }
  return kinds;
}

export function watchlistAlertNotification(
  kind: WatchlistAlertKind,
  item: { id: string; title: string; ticketsSold: number; rerollThreshold: number },
): { type: string; title: string; body: string; metadata: Record<string, unknown> } {
  if (kind === "ending_soon") {
    return {
      type: "watchlist_ending_soon",
      title: "Ending soon",
      body: `"${item.title}" on your watchlist ends within the hour.`,
      metadata: { itemId: item.id, kind },
    };
  }
  return {
    type: "watchlist_almost_full",
    title: "Almost full",
    body: `"${item.title}" on your watchlist is almost full (${item.ticketsSold}/${item.rerollThreshold} tickets needed).`,
    metadata: {
      itemId: item.id,
      kind,
      ticketsSold: item.ticketsSold,
      rerollThreshold: item.rerollThreshold,
    },
  };
}
