import { LANGUAGES } from "./i18n/languages";
import type { Language } from "./i18n/types";
// Pure wallet helpers (27 Dec 2026 Wallet redesign): pending-request
// surfacing, flow validation, and toman conversion. Kept free of React/API
// imports beyond payload types so the rules are unit-testable.
import type { TopUpPayload } from "@/lib/contracts";

export interface Withdrawal {
  id: string;
  amountUsd: number;
  status: string;
  method?: string;
  destination?: string;
  createdAt?: number | string;
  // Rial (convert-at-deposit): currency "IRR", amounts in rial/toman, rate
  // locked at submission (toman per USD), USD held from the single balance.
  currency?: string;
  amountRial?: number;
  amountToman?: number;
  lockedRateTomanPerUsd?: number;
  usdHeld?: number;
}

export function normalizeWithdrawals(data: unknown): Withdrawal[] {
  const list = Array.isArray(data)
    ? data
    : ((data as Record<string, unknown>)?.withdrawals ??
       (data as Record<string, unknown>)?.items ??
       []);
  if (!Array.isArray(list)) return [];
  return list.map((entry) => {
    const raw: Record<string, unknown> =
      entry && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
    return {
    id: String(raw.id),
    amountUsd: Number(raw.amountUsd ?? raw.usdHeld ?? raw.amount ?? 0),
    status: String(raw.status ?? "pending"),
    method: typeof raw.method === "string" ? raw.method : undefined,
    destination: typeof raw.destination === "string" ? raw.destination : undefined,
    createdAt: raw.createdAt as number | string | undefined,
    currency: typeof raw.currency === "string" ? raw.currency : undefined,
    amountRial: raw.amountRial != null ? Number(raw.amountRial) : undefined,
    amountToman:
      raw.amountToman != null
        ? Number(raw.amountToman)
        : raw.amountRial != null
          ? rialToToman(Number(raw.amountRial))
          : undefined,
    lockedRateTomanPerUsd:
      raw.lockedRateTomanPerUsd != null
        ? Number(raw.lockedRateTomanPerUsd)
        : raw.lockedRate != null
          ? Number(raw.lockedRate)
          : undefined,
    usdHeld: raw.usdHeld != null ? Number(raw.usdHeld) : undefined,
    };
  });
}

const PENDING_STATUSES = new Set(["pending", "processing", "under_review", "review", "created"]);

export function isPendingStatus(status: string): boolean {
  return PENDING_STATUSES.has(status.trim().toLowerCase());
}

/** A withdrawal approved by an admin but not yet paid still needs surfacing. */
export function isAwaitingPayout(status: string): boolean {
  return status.trim().toLowerCase() === "approved";
}

export interface WalletRequest {
  kind: "topup" | "withdrawal";
  id: string;
  amountUsd: number | null;
  status: string;
  method?: string;
  createdAtMs: number | null;
  currency?: string;
  amountRial?: number;
  amountToman?: number;
  lockedRateTomanPerUsd?: number;
}

function toMs(value: string | number | undefined): number | null {
  if (value == null) return null;
  const ms = typeof value === "number" ? value : Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

export function toWalletRequests(
  topUps: TopUpPayload[],
  withdrawals: Withdrawal[],
): WalletRequest[] {
  const requests: WalletRequest[] = [
    ...topUps.map((t) => ({
      kind: "topup" as const,
      id: t.id || `topup-${t.method ?? "manual"}-${t.createdAt ?? ""}`,
      amountUsd: t.amountUsd ?? null,
      status: t.status,
      method: t.method,
      createdAtMs: toMs(t.createdAt),
      currency: t.currency,
      amountRial: t.amountRial,
      amountToman: t.amountToman,
      lockedRateTomanPerUsd: t.lockedRateTomanPerUsd,
    })),
    ...withdrawals.map((w) => ({
      kind: "withdrawal" as const,
      id: w.id,
      amountUsd: w.amountUsd,
      status: w.status,
      method: w.method,
      createdAtMs: toMs(w.createdAt),
      currency: w.currency,
      amountRial: w.amountRial,
      amountToman: w.amountToman,
      lockedRateTomanPerUsd: w.lockedRateTomanPerUsd,
    })),
  ];
  // Newest first; undated requests keep their relative order at the end.
  return requests.sort((a, b) => (b.createdAtMs ?? -Infinity) - (a.createdAtMs ?? -Infinity));
}

/** Requests the user is still waiting on: pending top-ups/withdrawals and
 *  approved-but-unpaid withdrawals. These surface above activity. */
export function pendingRequests(requests: WalletRequest[]): WalletRequest[] {
  return requests.filter(
    (r) => isPendingStatus(r.status) || (r.kind === "withdrawal" && isAwaitingPayout(r.status)),
  );
}

export function settledRequests(requests: WalletRequest[]): WalletRequest[] {
  const pending = new Set(pendingRequests(requests));
  return requests.filter((r) => !pending.has(r));
}

export type WithdrawalValidationError = "amount" | "balance" | "destination";

export function validateWithdrawal(input: {
  amountRaw: string;
  balanceUsd: number;
  destination: string;
}): { ok: true; amountUsd: number } | { ok: false; error: WithdrawalValidationError } {
  const amountUsd = parseAmountInput(input.amountRaw);
  if (!Number.isFinite(amountUsd) || amountUsd < 10) return { ok: false, error: "amount" }; // min $10 withdrawal
  if (amountUsd > input.balanceUsd) return { ok: false, error: "balance" };
  if (!input.destination.trim()) return { ok: false, error: "destination" };
  return { ok: true, amountUsd };
}

export const STARS_MIN = 1;
export const DEFAULT_MIN_DEPOSIT_USD = 1;

/** The USD minimum in toman, rounded up to 10,000 so small rate moves don't fail the server check. */
export function minDepositToman(usdToTomanRate: number, minUsd = DEFAULT_MIN_DEPOSIT_USD): number {
  return Math.ceil((minUsd * usdToTomanRate) / 10_000) * 10_000;
}

/** Fewest Stars worth the USD minimum. */
export function minDepositStars(starsToUsdRate: number, minUsd = DEFAULT_MIN_DEPOSIT_USD): number {
  return Math.max(STARS_MIN, Math.ceil(minUsd / starsToUsdRate - 1e-9));
}
export const STARS_MAX = 100_000;

export function validateStarsAmount(
  amountRaw: string,
): { ok: true; amountStars: number } | { ok: false } {
  const amountStars = Math.floor(Number(amountRaw));
  if (!Number.isFinite(amountStars) || amountStars < STARS_MIN || amountStars > STARS_MAX) {
    return { ok: false };
  }
  return { ok: true, amountStars };
}

/** Toman equivalent at the platform rate (GET /api/settings/rate via
 *  usePlatformRate) — never a locally invented rate. */
export function usdToToman(amountUsd: number, usdToTomanRate: number): number {
  return Math.round(amountUsd * usdToTomanRate);
}

// ---- Rial (IRR), convert-at-deposit ---------------------------------------
// Joe's rule: the rate converts at the time of deposit and is fixed then,
// never fluid. One USD balance; rial top-ups credit USD at the rate locked
// at submission, rial withdrawals hold USD at their locked rate. The UI
// quotes at the current platform rate and labels it locked-on-submit; the
// backend response carries the authoritative lockedRateTomanPerUsd.

export const RIAL_PER_TOMAN = 10;

export function tomanToRial(amountToman: number): number {
  return Math.round(amountToman * RIAL_PER_TOMAN);
}

export function rialToToman(amountRial: number): number {
  return amountRial / RIAL_PER_TOMAN;
}

/** USD value of a toman amount at a toman-per-USD rate, rounded to cents.
 *  Used for live quotes and balance-aware validation; the credited/held USD
 *  on a submitted request is the backend's locked quote. */
export function quoteUsdForToman(amountToman: number, usdToTomanRate: number): number {
  if (!Number.isFinite(amountToman) || !Number.isFinite(usdToTomanRate) || usdToTomanRate <= 0) {
    return NaN;
  }
  return Math.round((amountToman / usdToTomanRate) * 100) / 100;
}

/** Parse a user-typed amount: Persian/Arabic digits, grouping separators
 *  ("," / "٬") and spaces are accepted, decimal point "." or "٫". */
export function parseAmountInput(raw: string): number {
  const normalized = raw
    .replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)))
    .replace(/[,٬\s_]/g, "")
    .replace(/٫/g, ".");
  if (!normalized) return NaN;
  return Number(normalized);
}

/** Grouped amount: Persian digits + grouping under fa, Latin under en. */
export function formatGrouped(value: number, language: Language): string {
  return new Intl.NumberFormat(LANGUAGES[language].locale, {
    maximumFractionDigits: 0,
  }).format(value);
}

export function isRialEntry(entry: { currency?: string; method?: string }): boolean {
  return entry.currency?.toUpperCase() === "IRR" || entry.method === "irr";
}

export function validateRialWithdrawal(input: {
  amountTomanRaw: string;
  balanceUsd: number;
  usdToTomanRate: number;
  destination: string;
}):
  | { ok: true; amountToman: number; amountRial: number; usdHeld: number }
  | { ok: false; error: WithdrawalValidationError } {
  const amountToman = Math.floor(parseAmountInput(input.amountTomanRaw));
  if (!Number.isFinite(amountToman) || amountToman < 1_000_000) return { ok: false, error: "amount" }; // min 1,000,000 toman withdrawal
  const usdHeld = quoteUsdForToman(amountToman, input.usdToTomanRate);
  if (!Number.isFinite(usdHeld) || usdHeld <= 0) return { ok: false, error: "amount" };
  // Compare unrounded: cent-rounding must not let an over-balance toman
  // amount through (e.g. balance $20 at 580k -> 11,600,001 toman).
  if (amountToman > input.balanceUsd * input.usdToTomanRate + 1e-9) {
    return { ok: false, error: "balance" };
  }
  if (!input.destination.trim()) return { ok: false, error: "destination" };
  return { ok: true, amountToman, amountRial: tomanToRial(amountToman), usdHeld };
}
