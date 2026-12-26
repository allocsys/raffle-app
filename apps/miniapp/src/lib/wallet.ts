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
}

export function normalizeWithdrawals(data: unknown): Withdrawal[] {
  const list = Array.isArray(data)
    ? data
    : ((data as Record<string, unknown>)?.withdrawals ??
       (data as Record<string, unknown>)?.items ??
       []);
  if (!Array.isArray(list)) return [];
  return list.map((raw: any) => ({
    id: String(raw.id),
    amountUsd: Number(raw.amountUsd ?? raw.amount ?? 0),
    status: String(raw.status ?? "pending"),
    method: raw.method,
    destination: raw.destination,
    createdAt: raw.createdAt,
  }));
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
    })),
    ...withdrawals.map((w) => ({
      kind: "withdrawal" as const,
      id: w.id,
      amountUsd: w.amountUsd,
      status: w.status,
      method: w.method,
      createdAtMs: toMs(w.createdAt),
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
  const amountUsd = Number(input.amountRaw);
  if (!Number.isFinite(amountUsd) || amountUsd <= 0) return { ok: false, error: "amount" };
  if (amountUsd > input.balanceUsd) return { ok: false, error: "balance" };
  if (!input.destination.trim()) return { ok: false, error: "destination" };
  return { ok: true, amountUsd };
}

export const STARS_MIN = 1;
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
