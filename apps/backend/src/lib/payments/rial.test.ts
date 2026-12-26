import { describe, expect, it } from "vitest";
import {
  centsToUsdString,
  holdRialWithdrawal,
  isRialTopupBody,
  isRialWithdrawalBody,
  parseDecimalRate,
  parseRialAmount,
  quoteRialTopup,
  rialToUsdCents,
  usdStringToCents,
} from "@/lib/payments/rial";
import {
  validateManualTopup,
  validateRialTopup,
  validateRialWithdrawal,
  validateWithdrawal,
} from "@/lib/payments/validation";

const rate = (text: string) => {
  const parsed = parseDecimalRate(text);
  if (!parsed) throw new Error(`bad test rate ${text}`);
  return parsed;
};

describe("rial conversion rounding", () => {
  it("floors top-up USD to the cent", () => {
    // 1,000,000 rial = 100,000 toman; at 60,000 toman/USD = $1.6666... -> $1.66
    const quote = quoteRialTopup(1_000_000n, rate("60000.00"));
    expect(quote.usdCents).toBe(166n);
    expect(quote.usd).toBe(1.66);
    expect(quote.usdText).toBe("1.66");
    expect(quote.amountToman).toBe(100_000);
    expect(quote.lockedRateTomanPerUsd).toBe(60_000);
  });

  it("ceils withdrawal USD hold to the cent", () => {
    const hold = holdRialWithdrawal(1_000_000n, rate("60000.00"));
    expect(hold.usdCents).toBe(167n);
    expect(hold.usd).toBe(1.67);
  });

  it("exact conversions do not round up/down", () => {
    // 600,000 rial = 60,000 toman = exactly $1.00 at 60,000.
    expect(quoteRialTopup(600_000n, rate("60000")).usdCents).toBe(100n);
    expect(holdRialWithdrawal(600_000n, rate("60000")).usdCents).toBe(100n);
  });

  it("one rial below an exact cent floors down / ceils up", () => {
    // 599,999 rial at 60,000 -> $0.99999833...
    expect(quoteRialTopup(599_999n, rate("60000")).usdCents).toBe(99n);
    expect(holdRialWithdrawal(599_999n, rate("60000")).usdCents).toBe(100n);
  });

  it("handles fractional rates exactly (no float error)", () => {
    // rate 0.01 toman/USD: 10,000 rial = 1,000 toman = $100,000.00 exactly.
    expect(rialToUsdCents(10_000n, rate("0.01"), "floor")).toBe(10_000_000n);
    // rate 33333.33: 10^12 rial -> cents = floor(10^13 * 100 / 3333333)
    const cents = rialToUsdCents(1_000_000_000_000n, rate("33333.33"), "floor");
    expect(cents).toBe((10_000_000_000_000n * 100n) / 3_333_333n);
  });

  it("minimum rial at a high rate can floor to zero (route rejects)", () => {
    // 10,000 rial = 1,000 toman; at 200,000 toman/USD = $0.005 -> floor $0.00, ceil $0.01
    expect(quoteRialTopup(10_000n, rate("200000")).usdCents).toBe(0n);
    expect(holdRialWithdrawal(10_000n, rate("200000")).usdCents).toBe(1n);
  });

  it("cents string/parse round-trips", () => {
    expect(centsToUsdString(0n)).toBe("0.00");
    expect(centsToUsdString(5n)).toBe("0.05");
    expect(centsToUsdString(-167n)).toBe("-1.67");
    expect(centsToUsdString(999_999_999_999n)).toBe("9999999999.99");
    expect(usdStringToCents("123.45")).toBe(12345n);
    expect(usdStringToCents("-0.05")).toBe(-5n);
    expect(usdStringToCents("100")).toBe(10000n);
    expect(usdStringToCents("1.234")).toBeNull();
    expect(usdStringToCents("abc")).toBeNull();
  });

  it("rejects invalid rates", () => {
    expect(parseDecimalRate("0")).toBeNull();
    expect(parseDecimalRate("-5")).toBeNull();
    expect(parseDecimalRate("abc")).toBeNull();
    expect(parseDecimalRate("100000001")).toBeNull();
    expect(parseDecimalRate("60000.00")?.text).toBe("60000.00");
  });
});

describe("rate lock", () => {
  it("approve/withdrawal use the locked rate, not a later settings rate", () => {
    const locked = rate("60000.00");
    const later = rate("70000.00");
    const submitted = quoteRialTopup(6_000_000n, locked);
    // Rate moves after submission: recomputing with the stored locked rate is
    // identical; recomputing with the new rate would differ (and must not happen).
    expect(quoteRialTopup(6_000_000n, locked).usdCents).toBe(submitted.usdCents);
    expect(quoteRialTopup(6_000_000n, later).usdCents).not.toBe(submitted.usdCents);
    const hold = holdRialWithdrawal(6_000_000n, locked);
    expect(holdRialWithdrawal(6_000_000n, locked).usdCents).toBe(hold.usdCents);
    expect(holdRialWithdrawal(6_000_000n, later).usdCents).not.toBe(hold.usdCents);
  });

  it("admin correction recalculates with the same locked rate", () => {
    const locked = rate("60000.00");
    // User claimed 6,000,000 rial ($10.00); admin corrects to 3,000,000 actually
    // received -> $5.00 at the locked rate, even if settings now say 50,000.
    expect(quoteRialTopup(6_000_000n, locked).usd).toBe(10);
    expect(quoteRialTopup(3_000_000n, locked).usd).toBe(5);
    expect(quoteRialTopup(3_000_000n, rate("50000")).usd).toBe(6);
  });
});

describe("rial amount parsing / bounds / alias", () => {
  it("accepts amountRial integer and digit string", () => {
    expect(parseRialAmount({ amountRial: 100_000 })).toEqual({ ok: true, amountRial: 100_000n });
    expect(parseRialAmount({ amountRial: "1000000000000" })).toEqual({
      ok: true,
      amountRial: 1_000_000_000_000n,
    });
  });

  it("accepts amountToman alias x10, including one decimal place", () => {
    expect(parseRialAmount({ amountToman: 10000 })).toEqual({ ok: true, amountRial: 100_000n });
    expect(parseRialAmount({ amountToman: "10000.5" })).toEqual({
      ok: true,
      amountRial: 100_005n,
    });
  });

  it("both present must agree exactly", () => {
    expect(parseRialAmount({ amountRial: 100_000, amountToman: 10000 }).ok).toBe(true);
    expect(parseRialAmount({ amountRial: 100_000, amountToman: 10001 })).toEqual({
      ok: false,
      error: "amount_rial_toman_mismatch",
    });
  });

  it("enforces bounds 100,000..10^12 and integer rial", () => {
    expect(parseRialAmount({ amountRial: 99_999 }).ok).toBe(false);
    expect(parseRialAmount({ amountRial: 1_000_000_000_001 }).ok).toBe(false);
    expect(parseRialAmount({ amountRial: 100_000.5 })).toEqual({
      ok: false,
      error: "invalid_amount_rial",
    });
    expect(parseRialAmount({ amountToman: 9999.99 }).ok).toBe(false);
    expect(parseRialAmount({})).toEqual({ ok: false, error: "amount_rial_required" });
    expect(parseRialAmount({ amountRial: "100,000" }).ok).toBe(false);
  });
});

describe("rial request validation", () => {
  it("validates rial top-up contract", () => {
    const ok = validateRialTopup({
      method: "irr",
      amountRial: 5_000_000,
      receiptReference: "ref-1",
      note: "paid",
    });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.value.amountRial).toBe(5_000_000n);
      expect(ok.value.reference).toBe("ref-1");
    }
    expect(validateRialTopup({ method: "irr", amountRial: 5_000_000 }).ok).toBe(false);
    expect(
      validateRialTopup({ method: "crypto", amountRial: 5_000_000, receiptReference: "x" }).ok,
    ).toBe(false);
    expect(
      validateRialTopup({
        method: "irr",
        currency: "USD",
        amountRial: 5_000_000,
        receiptReference: "x",
      }).ok,
    ).toBe(false);
  });

  it("validates rial withdrawal contract", () => {
    const ok = validateRialWithdrawal({
      currency: "IRR",
      amountToman: 1_000_000,
      method: "irr",
      destination: "IR00-123",
    });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.value.amountRial).toBe(10_000_000n);
    expect(validateRialWithdrawal({ currency: "IRR", amountRial: 5_000_000 }).ok).toBe(false);
    expect(
      validateRialWithdrawal({
        currency: "IRR",
        amountRial: 5_000_000,
        method: "crypto",
        destination: "x",
      }).ok,
    ).toBe(false);
  });

  it("detects rial bodies without breaking legacy USD irr", () => {
    expect(isRialTopupBody({ method: "irr", amountRial: 10_000 })).toBe(true);
    expect(isRialTopupBody({ method: "irr", amountUsd: 10 })).toBe(false);
    expect(isRialWithdrawalBody({ currency: "IRR", amountRial: 10_000 })).toBe(true);
    expect(isRialWithdrawalBody({ method: "irr", amountUsd: 10 })).toBe(false);
    expect(isRialWithdrawalBody({ amountUsd: 10 })).toBe(false);
  });
});

describe("USD back-compat", () => {
  it("legacy USD manual top-up incl. method irr still validates as USD", () => {
    const legacy = validateManualTopup({ method: "irr", amountUsd: 25, reference: "r1" }, "irr");
    expect(legacy.ok).toBe(true);
    if (legacy.ok) {
      expect(legacy.value.manualMethod).toBe("irr");
      expect(legacy.value.amountUsd).toBe(25);
    }
    const bank = validateManualTopup(
      { method: "bank_transfer", amountUsd: 10, receiptReference: "r2" },
      "bank_transfer",
    );
    expect(bank.ok).toBe(true);
  });

  it("USD withdrawal validation unchanged, currency omitted defaults in route", () => {
    const ok = validateWithdrawal({ amountUsd: 10, destination: "dest" });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.value.method).toBe("manual");
    const irrUsd = validateWithdrawal({ amountUsd: 10, method: "irr", destination: "dest" });
    expect(irrUsd.ok).toBe(true);
  });
});
