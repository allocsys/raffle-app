import { describe, expect, it } from "vitest";
import {
  formatGrouped,
  isPendingStatus,
  isRialEntry,
  normalizeWithdrawals,
  parseAmountInput,
  pendingRequests,
  quoteUsdForToman,
  rialToToman,
  settledRequests,
  tomanToRial,
  toWalletRequests,
  usdToToman,
  validateRialWithdrawal,
  validateStarsAmount,
  validateWithdrawal,
} from "./wallet";
import { normalizeTopUps } from "./contracts";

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
    expect(validateWithdrawal({ amountRaw: "10", balanceUsd: 0, destination: "x" })).toEqual({
      ok: false,
      error: "balance",
    });
  });
  it("requires a destination", () => {
    expect(validateWithdrawal({ amountRaw: "15", balanceUsd: 20, destination: "  " })).toEqual({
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

describe("rial conversion (convert-at-deposit)", () => {
  it("converts toman <-> rial at 10 rial per toman", () => {
    expect(tomanToRial(580_000)).toBe(5_800_000);
    expect(rialToToman(5_800_000)).toBe(580_000);
  });
  it("quotes USD at the locked/current rate, rounded to cents", () => {
    expect(quoteUsdForToman(580_000, 580_000)).toBe(1);
    expect(quoteUsdForToman(5_800_000, 580_000)).toBe(10);
    expect(quoteUsdForToman(100_000, 333_333)).toBe(0.3);
    expect(quoteUsdForToman(100, 0)).toBeNaN();
  });
  it("parses Persian digits and grouping separators", () => {
    expect(parseAmountInput("۵٬۸۰۰٬۰۰۰")).toBe(5_800_000);
    expect(parseAmountInput("5,800,000")).toBe(5_800_000);
    expect(parseAmountInput("۱۲٫۵")).toBe(12.5);
    expect(parseAmountInput("")).toBeNaN();
  });
  it("formats grouped Latin in EN and Persian digits in FA", () => {
    expect(formatGrouped(5_800_000, "en")).toBe("5,800,000");
    expect(formatGrouped(5_800_000, "fa")).toBe("۵٬۸۰۰٬۰۰۰");
  });
});

describe("validateRialWithdrawal", () => {
  const base = { balanceUsd: 20, usdToTomanRate: 580_000, destination: "IR00" };
  it("accepts in-balance toman and derives rial + USD held", () => {
    expect(validateRialWithdrawal({ ...base, amountTomanRaw: "۵٬۸۰۰٬۰۰۰" })).toEqual({
      ok: true,
      amountToman: 5_800_000,
      amountRial: 58_000_000,
      usdHeld: 10,
    });
  });
  it("rejects USD held above balance", () => {
    expect(validateRialWithdrawal({ ...base, amountTomanRaw: "11600001" })).toEqual({
      ok: false,
      error: "balance",
    });
    expect(
      validateRialWithdrawal({ ...base, balanceUsd: 0, amountTomanRaw: "1000000" }),
    ).toEqual({ ok: false, error: "balance" });
  });
  it("rejects zero/empty amount and missing destination", () => {
    expect(validateRialWithdrawal({ ...base, amountTomanRaw: "0" }).ok).toBe(false);
    expect(validateRialWithdrawal({ ...base, amountTomanRaw: "1000000", destination: " " })).toEqual({
      ok: false,
      error: "destination",
    });
  });
});

describe("rial normalizers", () => {
  it("normalizes rial top-up response with locked rate", () => {
    const [t] = normalizeTopUps({
      id: 9, status: "pending", method: "irr", currency: "IRR",
      amountRial: 58_000_000, amountToman: 5_800_000,
      lockedRateTomanPerUsd: 580_000, quotedAmountUsd: 10,
    });
    expect(t).toMatchObject({
      currency: "IRR", amountRial: 58_000_000, amountToman: 5_800_000,
      lockedRateTomanPerUsd: 580_000, quotedAmountUsd: 10, amountUsd: 10,
    });
    expect(isRialEntry(t)).toBe(true);
  });
  it("normalizes rial withdrawal and surfaces it in requests", () => {
    const withdrawals = normalizeWithdrawals({
      withdrawals: [{
        id: 3, status: "pending", method: "irr", currency: "IRR",
        amountRial: 29_000_000, lockedRate: 580_000, usdHeld: 5,
      }],
    });
    expect(withdrawals[0]).toMatchObject({
      amountToman: 2_900_000, lockedRateTomanPerUsd: 580_000, usdHeld: 5, amountUsd: 5,
    });
    const [r] = toWalletRequests([], withdrawals);
    expect(r).toMatchObject({ currency: "IRR", amountRial: 29_000_000, amountUsd: 5 });
    expect(pendingRequests([r])).toHaveLength(1);
  });
});
