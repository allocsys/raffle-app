import { describe, expect, it } from "vitest";
import {
  deriveTicketCount,
  rerollRequiredTickets,
  rerollThresholdPct,
  validateListingInput,
} from "./listings";
import { isRialReviewItem, normalizeReviewItems, normalizeStats, rialUsdAtLockedRate } from "./reviewsApi";
import { isTokenExpired } from "./auth";

describe("listing economics", () => {
  it("derives ticket count using ticket price, not an assumed $1", () => {
    // $999 item, 15% margin, $1 tickets -> 1149 (audit example).
    expect(deriveTicketCount(999, 15, 1)).toBe(1149);
    // Same item at $5/ticket -> ceil(1148.85 / 5) = 230, not 1149.
    expect(deriveTicketCount(999, 15, 5)).toBe(230);
    expect(deriveTicketCount(0, 15, 1)).toBe(0);
    expect(deriveTicketCount(999, 15, 0)).toBe(0);
  });

  it("reroll floor in tickets covers the item value", () => {
    expect(rerollThresholdPct(15)).toBe(87);
    // 87 is a percent; the ticket-count floor for a $999/$1 item is 999.
    expect(rerollRequiredTickets(999, 1)).toBe(999);
    expect(rerollRequiredTickets(999, 5)).toBe(200);
    // A 10-ticket item can reach its floor.
    expect(rerollRequiredTickets(9, 1)).toBe(9);
  });
});

describe("validateListingInput", () => {
  const valid = {
    title: "Prize",
    description: "",
    imageUrl: "https://example.com/p.png",
    valueUsd: 999,
    marginPct: 15,
    ticketPriceUsd: 1,
    ticketCount: 1149,
    endsAtIso: new Date(Date.now() + 86400_000).toISOString(),
    ticketsSold: 0,
    isEditMode: false,
    economicsFrozen: false,
  };
  it("accepts a sane listing", () => {
    expect(validateListingInput(valid)).toBeNull();
  });
  it("rejects overflow-prone and unsafe inputs", () => {
    expect(validateListingInput({ ...valid, valueUsd: 1e12 })).toMatch(/value/);
    expect(validateListingInput({ ...valid, marginPct: 500 })).toMatch(/Margin/);
    expect(validateListingInput({ ...valid, imageUrl: "http://example.com/p.png" })).toMatch(/https/);
    expect(validateListingInput({ ...valid, imageUrl: "not a url" })).toMatch(/valid URL/);
    expect(validateListingInput({ ...valid, ticketCount: 10, ticketsSold: 20 })).toMatch(/already sold/);
    expect(
      validateListingInput({ ...valid, endsAtIso: new Date(Date.now() - 1000).toISOString() }),
    ).toMatch(/future/);
  });
});

describe("normalizeStats / normalizeReviewItems", () => {
  it("normalizes wrapped stats (exact backend shape)", () => {
    expect(
      normalizeStats({
        stats: {
          totalUsers: 10, openItems: 3, totalItems: 8, ticketsSold: 20,
          totalTopupsUsd: 100, totalTicketSalesUsd: 42, totalPayoutsUsd: 5,
          totalRefundsUsd: 1, walletLiabilityUsd: 60, pendingTopups: 2,
          pendingWithdrawals: 1, pendingWithdrawalsUsd: 25, pendingKyc: 4,
          totalReferrals: 7,
        },
      }),
    ).toMatchObject({
      totalUsers: 10, openItems: 3, totalItems: 8, ticketsSold: 20,
      totalTicketSalesUsd: 42, walletLiabilityUsd: 60, pendingWithdrawalsUsd: 25,
      totalReferrals: 7,
    });
  });
  it("normalizes review queues", () => {
    const items = normalizeReviewItems(
      { topups: [{ id: 1, amount_usd: "15", receipt_reference: "R1", status: "pending" }] },
      "topups",
    );
    expect(items[0]).toMatchObject({ id: "1", amountUsd: 15, receiptReference: "R1" });
    expect(normalizeReviewItems(null, "kyc")).toEqual([]);
  });
});

describe("isTokenExpired", () => {
  function tokenWithExp(expSeconds: number): string {
    const payload = btoa(JSON.stringify({ exp: expSeconds }))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    return `header.${payload}.sig`;
  }
  it("detects expired and live tokens", () => {
    const now = Date.now();
    expect(isTokenExpired(tokenWithExp(Math.floor(now / 1000) - 60), now)).toBe(true);
    expect(isTokenExpired(tokenWithExp(Math.floor(now / 1000) + 3600), now)).toBe(false);
    expect(isTokenExpired("not-a-jwt", now)).toBe(false);
  });
});

describe("rial review items", () => {
  it("normalizes rial top-up/withdrawal queue entries", () => {
    const [topup] = normalizeReviewItems(
      { topups: [{ id: 1, status: "pending", method: "irr", currency: "IRR",
        amountRial: 58_000_000, lockedRateTomanPerUsd: 580_000, quotedAmountUsd: 10 }] },
      "topups",
    );
    expect(topup).toMatchObject({
      currency: "IRR", amountRial: 58_000_000, amountToman: 5_800_000,
      lockedRateTomanPerUsd: 580_000, amountUsd: 10,
    });
    expect(isRialReviewItem(topup)).toBe(true);
    const [wd] = normalizeReviewItems(
      [{ id: 2, status: "pending", method: "irr", amountRial: 29_000_000,
         lockedRate: 580_000, usdHeld: 5 }],
      "withdrawals",
    );
    expect(wd).toMatchObject({ amountToman: 2_900_000, amountUsd: 5 });
  });
  it("recalculates USD at the locked rate for corrections", () => {
    expect(rialUsdAtLockedRate(58_000_000, 580_000)).toBe(10);
    expect(rialUsdAtLockedRate(29_000_000, 580_000)).toBe(5);
    expect(rialUsdAtLockedRate(1000, undefined)).toBeNaN();
  });
});
