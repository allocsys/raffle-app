import { describe, expect, it } from "vitest";
import { isPurchasable, maskWinnerName } from "./Feed";
import { isAdult, normalizeKycStatus } from "./Kyc";
import { normalizeWithdrawals } from "./Wallet";
import type { Item } from "@/components/ItemCard";
import {
  normalizeNotifications,
  normalizeReferral,
  normalizeStarsQuote,
  normalizeTopUps,
  normalizeWatchlist,
  normalizeMyTickets,
  normalizeWinners,
} from "@/lib/contracts";
import { shareCardFileName, wrapCanvasText } from "./ShareCard";

const base: Item = {
  id: "1",
  title: "Prize",
  priceUsd: 1,
  priceToman: 580_000,
  oddsDenominator: 100,
  timeLeftLabel: "",
  endsAt: Date.now() + 3600_000,
  ticketsSold: 10,
  ticketsTotal: 100,
  watchlisted: false,
  status: "open",
};

describe("isPurchasable", () => {
  it("accepts a live open item", () => {
    expect(isPurchasable(base)).toBe(true);
  });
  it("rejects expired, paused, closed, and sold-out items", () => {
    expect(isPurchasable({ ...base, endsAt: Date.now() - 1 })).toBe(false);
    expect(isPurchasable({ ...base, isPaused: true })).toBe(false);
    expect(isPurchasable({ ...base, status: "completed" })).toBe(false);
    expect(isPurchasable({ ...base, status: "refunded" })).toBe(false);
    expect(isPurchasable({ ...base, ticketsSold: 100 })).toBe(false);
  });
});

describe("maskWinnerName", () => {
  it("keeps first name plus last initial", () => {
    expect(maskWinnerName("Sara Ahmadi")).toBe("Sara A.");
    expect(maskWinnerName("Sara")).toBe("Sara");
  });
  it("hides raw telegram ids", () => {
    expect(maskWinnerName("123456789")).toBe("");
    expect(maskWinnerName("#123456789")).toBe("");
  });
});

describe("normalizeKycStatus", () => {
  it("maps backend variants", () => {
    expect(normalizeKycStatus({ status: "approved" }).status).toBe("verified");
    expect(normalizeKycStatus({ kyc: { status: "under_review" } }).status).toBe("pending");
    expect(normalizeKycStatus({ status: "rejected", rejectionReason: "blurry" })).toEqual({
      status: "rejected",
      reason: "blurry",
    });
    expect(normalizeKycStatus({}).status).toBe("none");
    expect(normalizeKycStatus(null).status).toBe("none");
  });
});

describe("isAdult", () => {
  it("checks the 18th birthday boundary", () => {
    const now = new Date("2026-12-26T00:00:00");
    expect(isAdult("2008-12-26", now)).toBe(true);
    expect(isAdult("2008-12-27", now)).toBe(false);
    expect(isAdult("not-a-date", now)).toBe(false);
  });
});

describe("normalizeWithdrawals", () => {
  it("accepts wrapped and bare lists", () => {
    expect(
      normalizeWithdrawals({ withdrawals: [{ id: 7, amountUsd: "25.5", status: "pending" }] }),
    ).toEqual([
      { id: "7", amountUsd: 25.5, status: "pending", method: undefined, destination: undefined, createdAt: undefined },
    ]);
    expect(normalizeWithdrawals([{ id: "a", amount: 10 }])[0].amountUsd).toBe(10);
    expect(normalizeWithdrawals(null)).toEqual([]);
  });
});


describe("backend contract normalizers", () => {
  it("watchlist merges itemIds and items[]", () => {
    const w = normalizeWatchlist({ itemIds: ["1"], items: [{ id: 2, title: "B" }] });
    expect(w.itemIds).toEqual(["1", "2"]);
    expect(w.items).toHaveLength(1);
    expect(normalizeWatchlist(null)).toEqual({ itemIds: [], items: [] });
  });
  it("referral exact shape", () => {
    expect(
      normalizeReferral({
        referralCode: "ABC",
        referralLink: "https://t.me/bot?startapp=ref_ABC",
        referredCount: 2,
        earnedUsd: 1.5,
        referredUsers: [{ id: 5, username: "sara", firstName: "Sara", hasActivity: true }],
      }),
    ).toMatchObject({ referralCode: "ABC", referredCount: 2, earnedUsd: 1.5 });
  });
  it("winners / notifications / topups / stars quote", () => {
    expect(normalizeWinners({ winners: [{ drawId: "d1", winnerName: "Sara A", itemTitle: "Phone" }] }))
      .toEqual([{ id: "d1", name: "Sara A", itemWon: "Phone" }]);
    expect(normalizeNotifications({ notifications: [{ id: 1, title: "Hi", message: "Body" }] })[0])
      .toMatchObject({ id: "1", title: "Hi", body: "Body" });
    expect(normalizeTopUps({ topups: [{ id: 3, status: "pending", amountUsd: 10, method: "crypto" }] })[0])
      .toMatchObject({ id: "3", status: "pending", amountUsd: 10 });
    expect(normalizeTopUps({ id: 4, status: "confirmed", amountUsd: 2 })).toHaveLength(1);
    expect(
      normalizeStarsQuote({ invoiceUrl: "https://t.me/invoice", quotedRate: 0.013, quotedAmountUsd: 1.3, expiresAt: 123 }),
    ).toMatchObject({ invoiceUrl: "https://t.me/invoice", quotedAmountUsd: 1.3, id: "" });
  });
});

describe("ShareCard PNG helpers", () => {
  it("file name slugs the title", () => {
    expect(shareCardFileName("win", "iPhone 16 Pro!")).toBe("raffle-win-iphone-16-pro.png");
    expect(shareCardFileName("purchase", "!!!")).toBe("raffle-purchase.png");
  });
  it("wraps and ellipsizes", () => {
    const measure = (t: string) => t.length * 10;
    expect(wrapCanvasText(measure, "one two three", 70, 3)).toEqual(["one two", "three"]);
    const lines = wrapCanvasText(measure, "aaaa bbbb cccc dddd eeee", 90, 2);
    expect(lines).toHaveLength(2);
    expect(lines[1].endsWith("…")).toBe(true);
  });
});

describe("normalizeMyTickets (proposed contract)", () => {
  it("handles grouped tickets[] shape", () => {
    const entries = normalizeMyTickets({
      tickets: [
        { itemId: "a", itemTitle: "iPhone", status: "open", endsAt: 2000, ticketNumbers: [3, 7], quantity: 2 },
        { itemId: "b", itemTitle: "Coin", status: "won", endsAt: 1000, ticketNumbers: [1] },
      ],
    });
    expect(entries.map((e) => e.itemId)).toEqual(["b", "a"]);
    expect(entries[1].ticketNumbers).toEqual([3, 7]);
  });
  it("groups flat per-ticket rows by item", () => {
    const entries = normalizeMyTickets([
      { itemId: "a", itemTitle: "iPhone", ticketNumber: 3 },
      { itemId: "a", itemTitle: "iPhone", ticketNumber: 9 },
    ]);
    expect(entries).toHaveLength(1);
    expect(entries[0].ticketNumbers).toEqual([3, 9]);
    expect(entries[0].quantity).toBe(2);
  });
  it("empty/garbage payloads yield no entries", () => {
    expect(normalizeMyTickets(null)).toEqual([]);
    expect(normalizeMyTickets({ tickets: "nope" })).toEqual([]);
  });
});

describe("normalizeMyTickets outcome", () => {
  it("never shows a losing ticket as won", () => {
    const row = (outcome: string, status: string) =>
      normalizeMyTickets({ tickets: [{ item: { id: "a", status }, quantity: 1, outcome }] })[0]?.status;
    expect(row("lost", "completed")).toBe("lost");
    expect(row("won", "rerolled")).toBe("won");
    expect(row("active", "open")).toBe("open");
  });
});
