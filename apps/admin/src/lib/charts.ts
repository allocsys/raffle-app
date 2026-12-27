// Pure chart-data helpers for the admin dashboard (27 Dec 2026 upgrades).
// No chart dependency: Overview renders these as inline SVG.
import type { PlatformStats } from "@/lib/reviewsApi";

export interface BarDatum {
  label: string;
  value: number;
  /** 0..1 relative to the largest bar (0 when all values are 0). */
  fraction: number;
  display: string;
}

export function moneyFlowBars(stats: PlatformStats): BarDatum[] {
  const rows: Array<[string, number]> = [
    ["Top-ups", stats.totalTopupsUsd],
    ["Ticket sales", stats.totalTicketSalesUsd],
    ["Payouts", stats.totalPayoutsUsd],
    ["Refunds", stats.totalRefundsUsd],
    ["Wallet liability", stats.walletLiabilityUsd],
  ];
  const max = Math.max(0, ...rows.map(([, v]) => v));
  return rows.map(([label, value]) => ({
    label,
    value,
    fraction: max > 0 ? value / max : 0,
    display: `$${value.toLocaleString(undefined, { maximumFractionDigits: 2 })}`,
  }));
}

export interface DonutSlice {
  label: string;
  value: number;
  /** Share of the whole, 0..1. */
  share: number;
}

export function pendingQueueSlices(stats: PlatformStats): DonutSlice[] {
  const rows: Array<[string, number]> = [
    ["Top-ups", stats.pendingTopups],
    ["Withdrawals", stats.pendingWithdrawals],
    ["KYC", stats.pendingKyc],
  ];
  const total = rows.reduce((sum, [, v]) => sum + v, 0);
  return rows.map(([label, value]) => ({
    label,
    value,
    share: total > 0 ? value / total : 0,
  }));
}

/** SVG stroke-dasharray segments for a donut made of stroked circles. */
export function donutSegments(
  slices: DonutSlice[],
  circumference: number,
): Array<{ dash: number; offset: number }> {
  let consumed = 0;
  return slices.map((slice) => {
    const dash = slice.share * circumference;
    const segment = { dash, offset: -consumed };
    consumed += dash;
    return segment;
  });
}

export function listingSellThrough(
  listings: Array<{ ticketsSold: number; ticketCount: number }>,
): { sold: number; total: number; pct: number } {
  const sold = listings.reduce((sum, l) => sum + (l.ticketsSold || 0), 0);
  const total = listings.reduce((sum, l) => sum + (l.ticketCount || 0), 0);
  return { sold, total, pct: total > 0 ? Math.min(100, Math.round((sold / total) * 100)) : 0 };
}

/** A pending count safe to badge: finite, floored, never negative.
 *  Stats aliases are backend-controlled, so a stray -1/NaN/2.7 must not
 *  render as a badge or leak into an aria-label. */
export function sanitizePendingCount(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** Badge text for a pending count: null hides the badge, caps at "99+". */
export function badgeText(count: number | null | undefined): string | null {
  const n = sanitizePendingCount(count);
  if (n <= 0) return null;
  return n > 99 ? "99+" : String(n);
}

/** Total pending review items — drives the nav badge + Overview banner. */
export function pendingTotal(stats: PlatformStats | null | undefined): number {
  if (!stats) return 0;
  return (
    sanitizePendingCount(stats.pendingTopups) +
    sanitizePendingCount(stats.pendingWithdrawals) +
    sanitizePendingCount(stats.pendingKyc)
  );
}

export interface HubPendingCounts {
  /** Sponsor applications waiting for review. */
  sponsors: number;
  /** Campaigns waiting for review. */
  campaigns: number;
  /** Escrow receipts waiting for confirmation. */
  escrow: number;
  /** Campaigns + escrow — the Campaigns queue's total pending work. */
  campaignsTotal: number;
  /** All hub queues — drives the Reviews tab badge. */
  total: number;
}

/** Pending hub work from the shared stats fetch (aliases already folded
 *  into pendingSponsors/pendingCampaigns/pendingEscrow by normalizeStats).
 *  Null stats = not loaded yet: all zeros here; callers that must tell
 *  "unknown" from "none" check stats themselves. */
export function hubPendingCounts(
  stats: PlatformStats | null | undefined,
): HubPendingCounts {
  const sponsors = sanitizePendingCount(stats?.pendingSponsors);
  const campaigns = sanitizePendingCount(stats?.pendingCampaigns);
  const escrow = sanitizePendingCount(stats?.pendingEscrow);
  return {
    sponsors,
    campaigns,
    escrow,
    campaignsTotal: campaigns + escrow,
    total: sponsors + campaigns + escrow,
  };
}

/** Pending hub work — drives the Reviews tab badge; 0 until stats expose it. */
export function hubPendingTotal(stats: PlatformStats | null | undefined): number {
  return hubPendingCounts(stats).total;
}

export function formatUsd(value: number): string {
  return `$${value.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
}

export function formatCount(value: number): string {
  return value.toLocaleString();
}

// --- GET /api/admin/stats/timeseries?days=30 -----------------------------
// Daily UTC buckets, oldest first, zero-filled (backend adminQueues.ts).
export interface TimeseriesDay {
  date: string;
  newUsers: number;
  itemsCreated: number;
  ticketsSold: number;
  ticketSalesUsd: number;
  topupsUsd: number;
  payoutsUsd: number;
  refundsUsd: number;
  withdrawalsPaidUsd: number;
  drawsCompleted: number;
}

export type TimeseriesMetric = "ticketSalesUsd" | "topupsUsd" | "ticketsSold" | "newUsers";

export const TIMESERIES_METRICS: Array<{ key: TimeseriesMetric; label: string; money: boolean }> = [
  { key: "ticketSalesUsd", label: "Ticket sales", money: true },
  { key: "topupsUsd", label: "Top-ups", money: true },
  { key: "ticketsSold", label: "Tickets sold", money: false },
  { key: "newUsers", label: "New users", money: false },
];

export function normalizeTimeseries(data: unknown): TimeseriesDay[] {
  const series =
    data && typeof data === "object" && Array.isArray((data as { series?: unknown }).series)
      ? ((data as { series: unknown[] }).series as Array<Record<string, unknown>>)
      : [];
  const n = (v: unknown) => {
    const x = Number(v);
    return Number.isFinite(x) ? x : 0;
  };
  return series.map((row) => ({
    date: String(row.date ?? ""),
    newUsers: n(row.newUsers),
    itemsCreated: n(row.itemsCreated),
    ticketsSold: n(row.ticketsSold),
    ticketSalesUsd: n(row.ticketSalesUsd),
    topupsUsd: n(row.topupsUsd),
    payoutsUsd: n(row.payoutsUsd),
    refundsUsd: n(row.refundsUsd),
    withdrawalsPaidUsd: n(row.withdrawalsPaidUsd),
    drawsCompleted: n(row.drawsCompleted),
  }));
}

/** Bar fractions (0..1 vs the busiest day) + total for one metric. */
export function timeseriesBars(
  days: TimeseriesDay[],
  metric: TimeseriesMetric,
): { fractions: number[]; total: number; max: number } {
  const values = days.map((d) => d[metric]);
  const max = Math.max(0, ...values);
  return {
    fractions: values.map((v) => (max > 0 ? v / max : 0)),
    total: values.reduce((sum, v) => sum + v, 0),
    max,
  };
}
