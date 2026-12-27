import { describe, expect, it } from "vitest";
import {
  instructionForMethod,
  isQuoteExpired,
  mapKycErrorCode,
  normalizeLimits,
  normalizeNotificationsPage,
  normalizePaymentConfig,
  normalizeStarsIndicativeQuote,
  parseLimitExceeded,
  safeExternalUrl,
  supportLink,
  usagePct,
} from "./contracts";

describe("notifications page (server read-state)", () => {
  it("exact shape with unreadCount + cursor", () => {
    const page = normalizeNotificationsPage({
      notifications: [
        { id: 1, type: "topup", title: "Credited", body: "$5", status: "sent", metadata: {}, read: false, readAt: null, createdAt: 1 },
        { id: 2, title: "Old", read: true, readAt: "2026-12-27T00:00:00Z", createdAt: 2 },
      ],
      unreadCount: 3,
      nextCursor: "abc",
    });
    expect(page.unreadCount).toBe(3);
    expect(page.nextCursor).toBe("abc");
    expect(page.notifications[0]).toMatchObject({ id: "1", read: false, type: "topup" });
    expect(page.notifications[1].read).toBe(true);
  });
  it("derives unread when count absent; readAt implies read", () => {
    const page = normalizeNotificationsPage({
      notifications: [{ id: 1, title: "A", readAt: 123 }, { id: 2, title: "B" }],
    });
    expect(page.unreadCount).toBe(1);
    expect(page.nextCursor).toBeNull();
  });
});

describe("stars indicative quote", () => {
  it("normalizes quote-only shape and expiry", () => {
    const q = normalizeStarsIndicativeQuote({
      amountStars: 100, quotedAmountUsd: 1.3, starsToUsdRate: 0.013,
      indicative: true, expiresAt: "2026-12-27T01:00:00Z",
    });
    expect(q).toMatchObject({ amountStars: 100, quotedAmountUsd: 1.3, indicative: true });
    expect(isQuoteExpired(q, Date.parse("2026-12-27T00:59:00Z"))).toBe(false);
    expect(isQuoteExpired(q, Date.parse("2026-12-27T01:00:01Z"))).toBe(true);
    expect(isQuoteExpired({ expiresAt: 1000 }, 2_000_000)).toBe(true); // seconds epoch
    expect(isQuoteExpired({})).toBe(false);
  });
});

describe("payment config", () => {
  const config = normalizePaymentConfig({
    paymentInstructions: {
      bank_transfer: "Card 6037…", crypto: null, crypto_usdt: "USDT TRC20: T…",
      crypto_bnb: null, irr: "کارت …", other: null,
    },
    supportUrl: "https://example.com/support",
    supportUsername: "@MadSupport",
    supportTelegramUrl: null,
    termsUrl: "https://example.com/terms",
  });
  it("maps method to instruction key, crypto falls back to USDT text", () => {
    expect(instructionForMethod(config, "bank_transfer")).toContain("6037");
    expect(instructionForMethod(config, "crypto")).toContain("USDT");
    expect(instructionForMethod(config, "irr")).toBeTruthy();
    expect(instructionForMethod(config, "other")).toBeNull();
    expect(instructionForMethod(null, "irr")).toBeNull();
  });
  it("keeps instructions as plain strings (never parsed as HTML)", () => {
    const c = normalizePaymentConfig({
      paymentInstructions: { irr: "<script>alert(1)</script>" },
    });
    expect(instructionForMethod(c, "irr")).toBe("<script>alert(1)</script>");
  });
  it("support link prefers telegram, validates https", () => {
    expect(supportLink(config)).toBe("https://t.me/MadSupport");
    expect(supportLink({ ...config, supportTelegramUrl: "https://t.me/help" })).toBe("https://t.me/help");
    expect(safeExternalUrl("javascript:alert(1)")).toBeNull();
    expect(safeExternalUrl("http://example.com")).toBeNull();
    expect(safeExternalUrl("https://example.com/x")).toBe("https://example.com/x");
  });
});

describe("limits", () => {
  it("normalizes limits + usage, derives remaining", () => {
    const l = normalizeLimits({
      limits: { dailyDepositLimitUsd: 100, dailyTicketSpendLimitUsd: null },
      usage: { depositUsedTodayUsd: 30, ticketSpendUsedTodayUsd: 5, resetsAt: "2026-12-28T00:00:00Z" },
    });
    expect(l.dailyDepositLimitUsd).toBe(100);
    expect(l.dailyTicketSpendLimitUsd).toBeNull();
    expect(l.depositRemainingTodayUsd).toBe(70);
    expect(l.ticketSpendRemainingTodayUsd).toBeNull();
    expect(usagePct(30, 100)).toBe(30);
    expect(usagePct(150, 100)).toBe(100);
    expect(usagePct(5, null)).toBe(0);
  });
  it("0 limit means cleared", () => {
    expect(normalizeLimits({ limits: { dailyDepositLimitUsd: 0 }, usage: {} }).dailyDepositLimitUsd).toBeNull();
  });
  it("parses 403 limit-exceeded bodies only", () => {
    expect(
      parseLimitExceeded(403, {
        error: "daily_deposit_limit_exceeded", limitUsd: 100,
        usedTodayUsd: 100, remainingUsd: 0, resetsAt: "2026-12-28T00:00:00Z",
      }),
    ).toMatchObject({ kind: "deposit", remainingUsd: 0 });
    expect(parseLimitExceeded(403, { error: "daily_ticket_spend_limit_exceeded", remainingUsd: 2.5 }))
      .toMatchObject({ kind: "ticket_spend", remainingUsd: 2.5 });
    expect(parseLimitExceeded(400, { error: "daily_deposit_limit_exceeded" })).toBeNull();
    expect(parseLimitExceeded(403, { error: "forbidden" })).toBeNull();
  });
});

describe("kyc error mapping", () => {
  it("maps under_18 / invalid_date_of_birth", () => {
    expect(mapKycErrorCode({ error: "under_18" })).toBe("under18");
    expect(mapKycErrorCode({ error: "invalid_date_of_birth" })).toBe("invalidDob");
    expect(mapKycErrorCode({ error: "nope" })).toBeNull();
    expect(mapKycErrorCode(null)).toBeNull();
  });
});
