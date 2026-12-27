import { describe, expect, it } from "vitest";
import { donutSegments, listingSellThrough, moneyFlowBars, pendingQueueSlices } from "@/lib/charts";
import { normalizeStats } from "@/lib/reviewsApi";

const stats = normalizeStats({
  stats: {
    totalUsers: 10,
    openItems: 2,
    totalItems: 3,
    ticketsSold: 40,
    totalTopupsUsd: 100,
    totalTicketSalesUsd: 50,
    totalPayoutsUsd: 25,
    totalRefundsUsd: 0,
    walletLiabilityUsd: 75,
    pendingTopups: 3,
    pendingWithdrawals: 1,
    pendingWithdrawalsUsd: 20,
    pendingKyc: 0,
    totalReferrals: 4,
  },
});

describe("moneyFlowBars", () => {
  it("scales fractions to the largest value", () => {
    const bars = moneyFlowBars(stats);
    expect(bars.map((b) => b.label)).toEqual([
      "Top-ups",
      "Ticket sales",
      "Payouts",
      "Refunds",
      "Wallet liability",
    ]);
    expect(bars[0].fraction).toBe(1);
    expect(bars[1].fraction).toBe(0.5);
    expect(bars[3].fraction).toBe(0);
    expect(bars[0].display).toBe("$100");
  });
  it("all-zero stats give zero fractions, not NaN", () => {
    const bars = moneyFlowBars(normalizeStats({ stats: {} }));
    expect(bars.every((b) => b.fraction === 0)).toBe(true);
  });
});

describe("pendingQueueSlices / donutSegments", () => {
  it("shares sum to 1 and segments tile the circle", () => {
    const slices = pendingQueueSlices(stats);
    expect(slices.map((s) => s.value)).toEqual([3, 1, 0]);
    expect(slices[0].share).toBeCloseTo(0.75);
    const segments = donutSegments(slices, 100);
    expect(segments[0]).toEqual({ dash: 75, offset: -0 });
    expect(segments[1]).toEqual({ dash: 25, offset: -75 });
    expect(segments[2].dash).toBe(0);
  });
  it("empty queues give zero shares", () => {
    const slices = pendingQueueSlices(normalizeStats({ stats: {} }));
    expect(slices.every((s) => s.share === 0)).toBe(true);
  });
});

describe("listingSellThrough", () => {
  it("aggregates sold/total", () => {
    expect(
      listingSellThrough([
        { ticketsSold: 30, ticketCount: 100 },
        { ticketsSold: 10, ticketCount: 50 },
      ]),
    ).toEqual({ sold: 40, total: 150, pct: 27 });
    expect(listingSellThrough([])).toEqual({ sold: 0, total: 0, pct: 0 });
  });
});

import { badgeText, formatUsd, hubPendingCounts, hubPendingTotal, normalizeTimeseries, pendingTotal, sanitizePendingCount, timeseriesBars } from "./charts";

describe("pendingTotal / formatting", () => {
  it("sums pending queues and tolerates null stats", () => {
    expect(pendingTotal(null)).toBe(0);
    expect(
      pendingTotal(normalizeStats({ stats: { pendingTopups: 2, pendingWithdrawals: 3, pendingKyc: 1 } })),
    ).toBe(6);
  });
  it("formats USD with grouping", () => {
    expect(formatUsd(1234.5)).toBe("$1,234.5");
  });
});

describe("timeseries", () => {
  const series = normalizeTimeseries({
    days: 3,
    series: [
      { date: "2026-12-24", ticketSalesUsd: 10, ticketsSold: 2 },
      { date: "2026-12-25", ticketSalesUsd: 30, ticketsSold: 6 },
      { date: "2026-12-26", ticketSalesUsd: 0, ticketsSold: 0 },
    ],
  });
  it("normalizes daily buckets with zero defaults", () => {
    expect(series).toHaveLength(3);
    expect(series[0].newUsers).toBe(0);
    expect(series[1].ticketSalesUsd).toBe(30);
  });
  it("computes bar fractions and totals", () => {
    const bars = timeseriesBars(series, "ticketSalesUsd");
    expect(bars.total).toBe(40);
    expect(bars.max).toBe(30);
    expect(bars.fractions[1]).toBe(1);
    expect(bars.fractions[2]).toBe(0);
  });
  it("all-zero series gives zero fractions, not NaN", () => {
    const bars = timeseriesBars(normalizeTimeseries({ series: [{ date: "x" }] }), "newUsers");
    expect(bars.fractions).toEqual([0]);
  });
  it("tolerates malformed payloads", () => {
    expect(normalizeTimeseries(null)).toEqual([]);
    expect(normalizeTimeseries({ series: "nope" })).toEqual([]);
  });
});

describe("hub pending badges", () => {
  it("splits sponsors / campaigns / escrow and totals them", () => {
    const stats = normalizeStats({
      stats: { pendingSponsors: 2, pendingCampaigns: 3, pendingEscrow: 4 },
    });
    expect(hubPendingCounts(stats)).toEqual({
      sponsors: 2, campaigns: 3, escrow: 4, campaignsTotal: 7, total: 9,
    });
    expect(hubPendingTotal(stats)).toBe(9);
  });
  it("reads the backend alias fields", () => {
    const stats = normalizeStats({
      stats: { pendingSponsorApplications: 1, campaignsPending: 2, escrowPending: 3 },
    });
    expect(hubPendingCounts(stats).total).toBe(6);
  });
  it("null stats and junk counts badge as zero, never negative/NaN", () => {
    expect(hubPendingCounts(null).total).toBe(0);
    expect(hubPendingTotal(undefined)).toBe(0);
    expect(sanitizePendingCount(-3)).toBe(0);
    expect(sanitizePendingCount(Number.NaN)).toBe(0);
    expect(sanitizePendingCount("nope")).toBe(0);
    expect(sanitizePendingCount(2.9)).toBe(2);
    expect(pendingTotal(normalizeStats({ stats: { pendingTopups: -1, pendingKyc: 2 } }))).toBe(2);
  });
  it("badgeText hides at zero/unknown and caps at 99+", () => {
    expect(badgeText(0)).toBeNull();
    expect(badgeText(null)).toBeNull();
    expect(badgeText(undefined)).toBeNull();
    expect(badgeText(-5)).toBeNull();
    expect(badgeText(7)).toBe("7");
    expect(badgeText(99)).toBe("99");
    expect(badgeText(100)).toBe("99+");
    expect(badgeText(12345)).toBe("99+");
  });
});
