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
