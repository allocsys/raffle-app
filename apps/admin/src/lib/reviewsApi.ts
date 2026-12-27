// Admin review queues + platform stats (26 Dec 2026 audit fixes).
//
// Contracts (manual flows only; admin mounted at both /admin/* and
// /api/admin/* -- this client uses /api/admin/*):
//   GET  /api/admin/stats -> { stats: {...} }
//   GET  /api/admin/{topups,withdrawals,kyc}?status=pending
//   POST /api/admin/{topups,withdrawals,kyc}/:id/approve|reject
// Action bodies: { amountUsd?, note? } for approve, { reason? } for reject.
// Rial entries (convert-at-deposit) additionally expose currency "IRR",
// amountRial, amountToman, lockedRateTomanPerUsd (toman per USD, locked at
// submission) and the USD credit/hold (quotedAmountUsd / usdHeld /
// amountUsd). Approving a rial top-up with a corrected amount sends
// { amountRial, amountUsd } -- amountUsd recalculated at the locked rate --
// so the backend can store the correction in both currencies.
//
// Responses are normalized defensively (bare array or wrapped list, camelCase
// or snake_case fields) so minor backend naming differences do not break the
// queues; the canonical shapes above are what the backend should implement.

import { apiFetch } from "@/lib/api";
import { normalizeTimeseries, type TimeseriesDay } from "@/lib/charts";

export interface PlatformStats {
  totalUsers: number;
  openItems: number;
  totalItems: number;
  ticketsSold: number;
  totalTopupsUsd: number;
  totalTicketSalesUsd: number;
  totalPayoutsUsd: number;
  totalRefundsUsd: number;
  walletLiabilityUsd: number;
  pendingTopups: number;
  pendingWithdrawals: number;
  pendingWithdrawalsUsd: number;
  pendingKyc: number;
  totalReferrals: number;
  // Legacy aliases kept for older callers/tests during rollout.
  totalTicketsSold: number;
  activeListings: number;
  revenue30dUsd: number;
}

export type ReviewKind = "topups" | "withdrawals" | "kyc";

export interface ReviewItem {
  id: string;
  status: string;
  amountUsd?: number;
  currency?: string;
  amountRial?: number;
  amountToman?: number;
  lockedRateTomanPerUsd?: number;
  method?: string;
  receiptReference?: string;
  destination?: string;
  note?: string;
  userLabel?: string;
  dateOfBirth?: string;
  idType?: string;
  documentReference?: string;
  createdAt?: string;
}

function num(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

export function normalizeStats(data: unknown): PlatformStats {
  const raw =
    data && typeof data === "object"
      ? (((data as Record<string, unknown>).stats as Record<string, unknown> | undefined) ??
        (data as Record<string, unknown>))
      : {};
  const ticketsSold = num(raw.ticketsSold ?? raw.totalTicketsSold ?? raw.total_tickets_sold);
  const openItems = num(raw.openItems ?? raw.activeListings ?? raw.active_listings);
  return {
    totalUsers: num(raw.totalUsers ?? raw.total_users ?? raw.users),
    openItems,
    totalItems: num(raw.totalItems ?? raw.total_items),
    ticketsSold,
    totalTopupsUsd: num(raw.totalTopupsUsd),
    totalTicketSalesUsd: num(raw.totalTicketSalesUsd),
    totalPayoutsUsd: num(raw.totalPayoutsUsd),
    totalRefundsUsd: num(raw.totalRefundsUsd),
    walletLiabilityUsd: num(raw.walletLiabilityUsd),
    pendingTopups: num(raw.pendingTopups),
    pendingWithdrawals: num(raw.pendingWithdrawals),
    pendingWithdrawalsUsd: num(raw.pendingWithdrawalsUsd),
    pendingKyc: num(raw.pendingKyc),
    totalReferrals: num(raw.totalReferrals),
    totalTicketsSold: ticketsSold,
    activeListings: openItems,
    revenue30dUsd: num(raw.revenue30dUsd ?? raw.revenue_30d_usd ?? raw.totalTicketSalesUsd),
  };
}

function extractList(data: unknown, kind: ReviewKind): any[] {
  if (Array.isArray(data)) return data;
  if (!data || typeof data !== "object") return [];
  const obj = data as Record<string, unknown>;
  const candidates = [obj[kind], obj.items, obj.requests, obj.submissions, obj.results];
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) return candidate;
  }
  return [];
}

export function normalizeReviewItems(data: unknown, kind: ReviewKind): ReviewItem[] {
  return extractList(data, kind).map((raw: any) => ({
    id: String(raw.id),
    status: String(raw.status ?? "pending"),
    amountUsd:
      raw.amountUsd !== undefined ||
      raw.amount_usd !== undefined ||
      raw.quotedAmountUsd !== undefined ||
      raw.usdHeld !== undefined ||
      raw.amount !== undefined
        ? num(raw.amountUsd ?? raw.amount_usd ?? raw.quotedAmountUsd ?? raw.usdHeld ?? raw.amount)
        : undefined,
    currency: typeof raw.currency === "string" ? raw.currency : undefined,
    amountRial: raw.amountRial != null ? num(raw.amountRial) : undefined,
    amountToman:
      raw.amountToman != null
        ? num(raw.amountToman)
        : raw.amountRial != null
          ? num(raw.amountRial) / 10
          : undefined,
    lockedRateTomanPerUsd:
      raw.lockedRateTomanPerUsd != null
        ? num(raw.lockedRateTomanPerUsd)
        : raw.lockedRate != null
          ? num(raw.lockedRate)
          : undefined,
    method: raw.method,
    receiptReference: raw.receiptReference ?? raw.receipt_reference ?? raw.receiptRef,
    destination: raw.destination,
    note: raw.note,
    userLabel:
      raw.userLabel ??
      raw.username ??
      raw.userName ??
      (raw.telegramId !== undefined ? `#${raw.telegramId}` : undefined) ??
      (raw.userId !== undefined ? `#${raw.userId}` : undefined),
    dateOfBirth: raw.dateOfBirth ?? raw.date_of_birth,
    idType: raw.idType ?? raw.id_type,
    documentReference: raw.documentReference ?? raw.document_reference,
    createdAt: raw.createdAt ?? raw.created_at,
  }));
}

function extractMessage(body: unknown, fallback: string): string {
  if (body && typeof body === "object") {
    const obj = body as Record<string, unknown>;
    if (typeof obj.message === "string") return obj.message;
    if (typeof obj.error === "string") return obj.error;
  }
  return fallback;
}

export async function fetchStats(token: string): Promise<PlatformStats> {
  const res = await apiFetch("/api/admin/stats", { token });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(extractMessage(data, "Couldn't load platform stats."));
  return normalizeStats(data);
}

export async function fetchReviewQueue(token: string, kind: ReviewKind): Promise<ReviewItem[]> {
  const res = await apiFetch(`/api/admin/${kind}?status=pending`, { token });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(extractMessage(data, `Couldn't load ${kind}.`));
  // Pending first, then the rest in server order.
  const items = normalizeReviewItems(data, kind);
  return items.sort((a, b) => Number(b.status === "pending") - Number(a.status === "pending"));
}

export function isRialReviewItem(item: ReviewItem): boolean {
  return item.currency?.toUpperCase() === "IRR" || item.method === "irr";
}

/** USD value of a rial amount at the item's locked rate (toman per USD),
 *  rounded to cents. NaN when no locked rate is present. */
export function rialUsdAtLockedRate(amountRial: number, lockedRateTomanPerUsd?: number): number {
  if (!lockedRateTomanPerUsd || lockedRateTomanPerUsd <= 0) return NaN;
  return Math.round((amountRial / 10 / lockedRateTomanPerUsd) * 100) / 100;
}

export async function reviewAction(
  token: string,
  kind: ReviewKind,
  id: string,
  action: "approve" | "reject",
  note?: string,
  amountUsd?: number,
  amountRial?: number,
): Promise<void> {
  const res = await apiFetch(`/api/admin/${kind}/${id}/${action}`, {
    method: "POST",
    token,
    body:
      action === "reject"
        ? { reason: note || undefined }
        : {
            // Rial approve: send amountRial only -- backend recalculates USD
            // at the locked rate and rejects a USD correction (rate must
            // never become fluid).
            ...(amountRial != null && Number.isFinite(amountRial)
              ? { amountRial }
              : amountUsd != null && Number.isFinite(amountUsd)
                ? { amountUsd }
                : {}),
            note: note || undefined,
          },
  });
  if (res.ok || res.status === 204) return;
  const data = await res.json().catch(() => null);
  throw new Error(extractMessage(data, `Couldn't ${action} this item.`));
}

export async function fetchTimeseries(token: string, days = 30): Promise<TimeseriesDay[]> {
  const res = await apiFetch(`/api/admin/stats/timeseries?days=${days}`, { token });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(extractMessage(data, "Couldn't load activity chart."));
  return normalizeTimeseries(data);
}
