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

/** Total pending review items — drives the nav badge + Overview banner. */
export function pendingTotal(stats: PlatformStats | null | undefined): number {
  if (!stats) return 0;
  return stats.pendingTopups + stats.pendingWithdrawals + stats.pendingKyc;
}

/** Pending hub work (sponsor applications + campaign reviews + escrow
 *  confirmations) — drives the More tab badge; 0 until stats expose it. */
export function hubPendingTotal(stats: PlatformStats | null | undefined): number {
  if (!stats) return 0;
  return stats.pendingSponsors + stats.pendingCampaigns + stats.pendingEscrow;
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
