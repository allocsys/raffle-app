import { describe, expect, it } from "vitest";
import {
  isPendingStatus,
  normalizeWithdrawals,
  pendingRequests,
  settledRequests,
  toWalletRequests,
  usdToToman,
  validateStarsAmount,
  validateWithdrawal,
} from "./wallet";

describe("pending request surfacing", () => {
  const requests = toWalletRequests(
    [
      { id: "t1", status: "pending", amountUsd: 20, method: "bank_transfer", createdAt: 1000 },
      { id: "t2", status: "confirmed", amountUsd: 50, method: "stars", createdAt: 3000 },
      { id: "t3", status: "Processing", amountUsd: 5, method: "stars", createdAt: 2000 },
    ],
    [
      { id: "w1", status: "approved", amountUsd: 10, createdAt: 4000 },
      { id: "w2", status: "paid", amountUsd: 10, createdAt: 5000 },
      { id: "w3", status: "rejected", amountUsd: 10 },
    ],
  );

  it("sorts newest first with undated last", () => {
    expect(requests.map((r) => r.id)).toEqual(["w2", "w1", "t2", "t3", "t1", "w3"]);
  });

  it("surfaces pending top-ups/withdrawals and approved-unpaid withdrawals", () => {
    expect(pendingRequests(requests).map((r) => r.id)).toEqual(["w1", "t3", "t1"]);
  });

  it("settled is the complement", () => {
    expect(settledRequests(requests).map((r) => r.id)).toEqual(["w2", "t2", "w3"]);
  });

  it("status matching is case/space tolerant", () => {
    expect(isPendingStatus(" Pending ")).toBe(true);
    expect(isPendingStatus("paid")).toBe(false);
  });
});

describe("validateWithdrawal", () => {
  it("accepts an in-balance amount with destination", () => {
    expect(validateWithdrawal({ amountRaw: "12.50", balanceUsd: 20, destination: " card " })).toEqual({
      ok: true,
      amountUsd: 12.5,
    });
  });
  it("rejects empty/zero/negative amounts", () => {
    for (const amountRaw of ["", "0", "-5", "abc"]) {
      expect(validateWithdrawal({ amountRaw, balanceUsd: 20, destination: "x" })).toEqual({
        ok: false,
        error: "amount",
      });
    }
  });
  it("rejects amounts above balance (including any amount at $0)", () => {
    expect(validateWithdrawal({ amountRaw: "20.01", balanceUsd: 20, destination: "x" })).toEqual({
      ok: false,
      error: "balance",
    });
    expect(validateWithdrawal({ amountRaw: "1", balanceUsd: 0, destination: "x" })).toEqual({
      ok: false,
      error: "balance",
    });
  });
  it("requires a destination", () => {
    expect(validateWithdrawal({ amountRaw: "5", balanceUsd: 20, destination: "  " })).toEqual({
      ok: false,
      error: "destination",
    });
  });
});

describe("validateStarsAmount", () => {
  it("floors and bounds to 1..100000", () => {
    expect(validateStarsAmount("100.9")).toEqual({ ok: true, amountStars: 100 });
    expect(validateStarsAmount("0")).toEqual({ ok: false });
    expect(validateStarsAmount("100001")).toEqual({ ok: false });
    expect(validateStarsAmount("")).toEqual({ ok: false });
  });
});

describe("usdToToman", () => {
  it("converts at the supplied platform rate, rounded", () => {
    expect(usdToToman(10, 580_000)).toBe(5_800_000);
    expect(usdToToman(0, 580_000)).toBe(0);
    expect(usdToToman(1.5, 333)).toBe(500);
  });
});

describe("normalizeWithdrawals (moved from Wallet.tsx)", () => {
  it("still normalizes wrapped and bare payloads", () => {
    expect(normalizeWithdrawals({ withdrawals: [{ id: 7, amountUsd: "25.5", status: "pending" }] })[0]).toMatchObject({
      id: "7",
      amountUsd: 25.5,
      status: "pending",
    });
    expect(normalizeWithdrawals(null)).toEqual([]);
  });
});
