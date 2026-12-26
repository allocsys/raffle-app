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
