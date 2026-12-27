import { describe, expect, it } from "vitest";
import {
  EMPTY_PAYMENT_CONFIG,
  exceedsDailyLimit,
  normalizePaymentInstructions,
  parseLimitsUpdate,
  parsePaymentConfigUpdate,
  parseSupportUsername,
  quoteStars,
  remainingDailyLimit,
  toPaymentConfigResponse,
  utcDayWindow,
  validateDateOfBirth,
  watchlistAlertKinds,
  watchlistAlertNotification,
} from "@/lib/gapfill";
import { notificationCategory } from "@/lib/notificationPrefs";
import { validateStarsAmount } from "@/lib/payments/validation";

describe("KYC date of birth / 18+ gate", () => {
  const now = new Date("2026-12-27T12:00:00Z");
  it("absent DOB is allowed (KYC optional)", () => {
    expect(validateDateOfBirth(undefined, now)).toEqual({ ok: true, dateOfBirth: null });
    expect(validateDateOfBirth(null, now)).toEqual({ ok: true, dateOfBirth: null });
    expect(validateDateOfBirth("", now)).toEqual({ ok: true, dateOfBirth: null });
  });
  it("exact 18th birthday passes, one day younger is under_18", () => {
    expect(validateDateOfBirth("2008-12-27", now)).toEqual({ ok: true, dateOfBirth: "2008-12-27" });
    expect(validateDateOfBirth("2008-12-28", now)).toEqual({ ok: false, error: "under_18" });
    expect(validateDateOfBirth("2015-06-01", now)).toEqual({ ok: false, error: "under_18" });
  });
  it("leap-day birthday turns 18 on Mar 1 of a non-leap year", () => {
    expect(validateDateOfBirth("2008-02-29", new Date("2026-02-28T00:00:00Z"))).toEqual({
      ok: false,
      error: "under_18",
    });
    expect(validateDateOfBirth("2008-02-29", new Date("2026-03-01T00:00:00Z")).ok).toBe(true);
  });
  it("rejects future, impossible, malformed and >120 DOBs", () => {
    expect(validateDateOfBirth("2026-12-28", now)).toEqual({
      ok: false,
      error: "invalid_date_of_birth",
    });
    expect(validateDateOfBirth("2026-02-30", now).ok).toBe(false);
    expect(validateDateOfBirth("27-12-2008", now).ok).toBe(false);
    expect(validateDateOfBirth(20081227, now).ok).toBe(false);
    expect(validateDateOfBirth("1900-01-01", now).ok).toBe(false);
    expect(validateDateOfBirth("1990-05-05", now).ok).toBe(true);
  });
});

describe("Stars quote-only", () => {
  it("quotes indicative USD at the current rate with a freshness expiry", () => {
    const q = quoteStars(100, 0.013, 1_000_000);
    expect(q).toEqual({
      amountStars: 100,
      quotedAmountUsd: 1.3,
      starsToUsdRate: 0.013,
      indicative: true,
      expiresAt: 1_000_000 + 5 * 60 * 1000,
    });
  });
  it("rounds to cents like the invoice path", () => {
    expect(quoteStars(333, 0.013).quotedAmountUsd).toBe(4.33);
  });
  it("shares the invoice amount bounds", () => {
    expect(validateStarsAmount(0).ok).toBe(false);
    expect(validateStarsAmount(1.5).ok).toBe(false);
    expect(validateStarsAmount(100_001).ok).toBe(false);
    expect(validateStarsAmount(100_000)).toEqual({ ok: true, stars: 100_000 });
    expect(validateStarsAmount(undefined).ok).toBe(false); // item 16: required, no fallback
  });
});

describe("payment/support config", () => {
  it("defaults are empty/null for every method (no demo addresses)", () => {
    const res = toPaymentConfigResponse(EMPTY_PAYMENT_CONFIG);
    expect(Object.values(res.paymentInstructions)).toEqual([null, null, null, null, null, null]);
    expect(res.supportUrl).toBeNull();
    expect(res.supportUsername).toBeNull();
    expect(res.supportTelegramUrl).toBeNull();
    expect(res.termsUrl).toBeNull();
  });
  it("accepts canonical methods and toman/rial/usdt aliases, normalises keys", () => {
    const r = parsePaymentConfigUpdate(
      {
        paymentInstructions: {
          bank_transfer: "IBAN ... reference your receipt id",
          toman: "Card-to-card, then submit the receipt reference",
          usdt: "Send USDT, then submit the tx hash",
        },
        supportUsername: "@MadRaffleSupport",
        termsUrl: "https://example.com/terms",
      },
      EMPTY_PAYMENT_CONFIG,
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.paymentInstructions.irr).toContain("Card-to-card");
      expect(r.value.paymentInstructions.crypto_usdt).toContain("tx hash");
      expect(r.value.supportUsername).toBe("MadRaffleSupport");
      expect(toPaymentConfigResponse(r.value).supportTelegramUrl).toBe(
        "https://t.me/MadRaffleSupport",
      );
    }
  });
  it("partial updates keep other fields; empty/null clears", () => {
    const current = {
      paymentInstructions: { irr: "old", crypto: "keep" },
      supportUrl: "https://example.com/help",
      supportUsername: "some_support",
      termsUrl: null,
    };
    const r = parsePaymentConfigUpdate(
      { paymentInstructions: { rial: null }, supportUrl: "" },
      current,
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.paymentInstructions).toEqual({ crypto: "keep" });
      expect(r.value.supportUrl).toBeNull();
      expect(r.value.supportUsername).toBe("some_support");
    }
  });
  it("rejects unknown methods/keys, long instructions, bad URLs/usernames", () => {
    expect(
      parsePaymentConfigUpdate({ paymentInstructions: { paypal: "x" } }, EMPTY_PAYMENT_CONFIG).ok,
    ).toBe(false);
    expect(
      parsePaymentConfigUpdate(
        { paymentInstructions: { irr: "x".repeat(2001) } },
        EMPTY_PAYMENT_CONFIG,
      ).ok,
    ).toBe(false);
    expect(parsePaymentConfigUpdate({ paymentInstructions: {} }, EMPTY_PAYMENT_CONFIG).ok).toBe(
      false,
    );
    expect(
      parsePaymentConfigUpdate({ supportUrl: "http://example.com" }, EMPTY_PAYMENT_CONFIG).ok,
    ).toBe(false);
    expect(
      parsePaymentConfigUpdate({ termsUrl: "javascript:alert(1)" }, EMPTY_PAYMENT_CONFIG).ok,
    ).toBe(false);
    expect(
      parsePaymentConfigUpdate({ supportUsername: "no spaces!" }, EMPTY_PAYMENT_CONFIG).ok,
    ).toBe(false);
    expect(parsePaymentConfigUpdate({ supportUsername: "abc" }, EMPTY_PAYMENT_CONFIG).ok).toBe(
      false,
    );
    expect(parsePaymentConfigUpdate({ bogus: 1 }, EMPTY_PAYMENT_CONFIG).ok).toBe(false);
    expect(parsePaymentConfigUpdate({}, EMPTY_PAYMENT_CONFIG).ok).toBe(false);
  });
  it("support username parsing strips @ and validates Telegram shape", () => {
    expect(parseSupportUsername("@valid_name1")).toEqual({ ok: true, value: "valid_name1" });
    expect(parseSupportUsername("1starts_with_digit")).toEqual({ ok: false });
    expect(parseSupportUsername(null)).toEqual({ ok: true, value: null });
    expect(parseSupportUsername(undefined)).toEqual({ ok: true, value: undefined });
  });
  it("stored junk instructions are dropped on read", () => {
    expect(
      normalizePaymentInstructions({ irr: " ok ", evil: "x", crypto: 42, other: "  " }),
    ).toEqual({
      irr: "ok",
    });
    expect(normalizePaymentInstructions(null)).toEqual({});
    expect(normalizePaymentInstructions("nope")).toEqual({});
  });
});

describe("responsible-play limits", () => {
  const current = { dailyDepositLimitUsd: 100, dailyTicketSpendLimitUsd: null };
  it("parses partial updates; 0/null clears; lowering below usage is allowed", () => {
    expect(parseLimitsUpdate({ dailyDepositLimitUsd: 50 }, current)).toEqual({
      ok: true,
      value: { dailyDepositLimitUsd: 50, dailyTicketSpendLimitUsd: null },
    });
    expect(parseLimitsUpdate({ dailyDepositLimitUsd: 0 }, current)).toEqual({
      ok: true,
      value: { dailyDepositLimitUsd: null, dailyTicketSpendLimitUsd: null },
    });
    expect(parseLimitsUpdate({ dailyTicketSpendLimitUsd: null }, current).ok).toBe(true);
    expect(parseLimitsUpdate({ dailyTicketSpendLimitUsd: 25.555 }, current)).toEqual({
      ok: true,
      value: { dailyDepositLimitUsd: 100, dailyTicketSpendLimitUsd: 25.56 },
    });
    // Item 16: string limits are coercion, rejected.
    expect(parseLimitsUpdate({ dailyTicketSpendLimitUsd: "25.555" }, current).ok).toBe(false);
    expect(parseLimitsUpdate({ dailyDepositLimitUsd: "0" }, current).ok).toBe(false);
    expect(parseLimitsUpdate({ dailyDepositLimitUsd: true }, current).ok).toBe(false);
  });
  it("rejects negative, over-max, non-numeric, empty and unknown-key updates", () => {
    expect(parseLimitsUpdate({ dailyDepositLimitUsd: -1 }, current).ok).toBe(false);
    expect(parseLimitsUpdate({ dailyDepositLimitUsd: 100_001 }, current).ok).toBe(false);
    expect(parseLimitsUpdate({ dailyDepositLimitUsd: "lots" }, current).ok).toBe(false);
    expect(parseLimitsUpdate({ dailyDepositLimitUsd: 0.001 }, current).ok).toBe(false);
    expect(parseLimitsUpdate({}, current).ok).toBe(false);
    expect(parseLimitsUpdate({ weeklyLimitUsd: 10 }, current).ok).toBe(false);
  });
  it("exactly-at-limit fits; one cent over breaches; null never breaches", () => {
    expect(exceedsDailyLimit(100, 90, 10)).toBe(false);
    expect(exceedsDailyLimit(100, 90, 10.01)).toBe(true);
    expect(exceedsDailyLimit(100, 100, 0.01)).toBe(true);
    expect(exceedsDailyLimit(null, 1_000_000, 1_000_000)).toBe(false);
    expect(remainingDailyLimit(100, 130)).toBe(0);
    expect(remainingDailyLimit(100, 33.33)).toBe(66.67);
    expect(remainingDailyLimit(null, 10)).toBeNull();
  });
  it("UTC day window resets at midnight UTC", () => {
    const { start, nextStart } = utcDayWindow(new Date("2026-12-27T23:59:59Z"));
    expect(start.toISOString()).toBe("2026-12-27T00:00:00.000Z");
    expect(nextStart.toISOString()).toBe("2026-12-28T00:00:00.000Z");
  });
});

describe("watchlist alerts", () => {
  const now = new Date("2026-12-27T12:00:00Z");
  const base = {
    status: "open",
    isPaused: false,
    startsAt: null,
    endsAt: new Date("2026-12-28T12:00:00Z"),
    ticketsSold: 0,
    rerollThreshold: 100,
  };
  it("ending_soon only inside the final hour of a live item", () => {
    expect(watchlistAlertKinds({ ...base, endsAt: new Date("2026-12-27T12:59:00Z") }, now)).toEqual(
      ["ending_soon"],
    );
    expect(watchlistAlertKinds({ ...base, endsAt: new Date("2026-12-27T13:00:00Z") }, now)).toEqual(
      ["ending_soon"],
    );
    expect(watchlistAlertKinds({ ...base, endsAt: new Date("2026-12-27T13:00:01Z") }, now)).toEqual(
      [],
    );
    expect(watchlistAlertKinds({ ...base, endsAt: new Date("2026-12-27T11:59:00Z") }, now)).toEqual(
      [],
    );
  });
  it("almost_full at >=90% of reroll threshold, stops at the threshold", () => {
    expect(watchlistAlertKinds({ ...base, ticketsSold: 89 }, now)).toEqual([]);
    expect(watchlistAlertKinds({ ...base, ticketsSold: 90 }, now)).toEqual(["almost_full"]);
    expect(watchlistAlertKinds({ ...base, ticketsSold: 99 }, now)).toEqual(["almost_full"]);
    expect(watchlistAlertKinds({ ...base, ticketsSold: 100 }, now)).toEqual([]);
    // Small thresholds round the 90% mark up.
    expect(watchlistAlertKinds({ ...base, ticketsSold: 8, rerollThreshold: 9 }, now)).toEqual([]);
    expect(watchlistAlertKinds({ ...base, ticketsSold: 9, rerollThreshold: 10 }, now)).toEqual([
      "almost_full",
    ]);
  });
  it("both kinds can qualify; paused/closed/not-started never alert", () => {
    const soon = { ...base, endsAt: new Date("2026-12-27T12:30:00Z"), ticketsSold: 95 };
    expect(watchlistAlertKinds(soon, now)).toEqual(["ending_soon", "almost_full"]);
    expect(watchlistAlertKinds({ ...soon, isPaused: true }, now)).toEqual([]);
    expect(watchlistAlertKinds({ ...soon, status: "sold_out" }, now)).toEqual([]);
    expect(
      watchlistAlertKinds({ ...soon, startsAt: new Date("2026-12-27T12:15:00Z") }, now),
    ).toEqual([]);
  });
  it("notification payloads carry item + kind and map to drawResults prefs", () => {
    const note = watchlistAlertNotification("almost_full", {
      id: "item-1",
      title: "Phone",
      ticketsSold: 95,
      rerollThreshold: 100,
    });
    expect(note.type).toBe("watchlist_almost_full");
    expect(note.body).toContain("95/100");
    expect(note.metadata).toMatchObject({ itemId: "item-1", kind: "almost_full" });
    expect(notificationCategory("watchlist_ending_soon")).toBe("drawResults");
    expect(notificationCategory("watchlist_almost_full")).toBe("drawResults");
  });
});
