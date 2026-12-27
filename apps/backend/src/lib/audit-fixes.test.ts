import { describe, expect, it } from "vitest";
import {
  generateDrawSeed,
  selectWinningTicket,
  sha256Hex,
  verifyDrawTranscript,
} from "./draw/fairness";
import { validateInitData } from "./telegram/initData";
import { issueSessionToken, verifySessionToken } from "./auth/session";
import { RateLimiter } from "./auth/rateLimit";
import {
  canTransitionTopup,
  canTransitionWithdrawal,
  validateManualTopup,
  validateStarsAmount,
  validateStarsBinding,
  validateWithdrawal,
} from "./payments/validation";
import { isAttributionEligible, parseReferralParam } from "./referral";
import { isUuid, isValidIdempotencyKey } from "./http";

describe("commit-reveal draw fairness", () => {
  it("seed hash commits and transcript verifies; tampering fails", async () => {
    const seed = generateDrawSeed();
    const seedHash = await sha256Hex(seed);
    const winning = await selectWinningTicket(seed, "item-1", 1149);
    expect(winning).toBeGreaterThanOrEqual(1);
    expect(winning).toBeLessThanOrEqual(1149);
    const t = {
      algorithm: "sha256-commit-reveal-rejection-v1" as const,
      itemId: "item-1",
      seedHash,
      seed,
      ticketsSold: 1149,
      winningTicketNumber: winning,
    };
    await expect(verifyDrawTranscript(t)).resolves.toBe(true);
    await expect(verifyDrawTranscript({ ...t, seed: generateDrawSeed() })).resolves.toBe(false);
    await expect(
      verifyDrawTranscript({ ...t, winningTicketNumber: winning === 1 ? 2 : 1 }),
    ).resolves.toBe(false);
  });
  it("selection is deterministic and in-range for small pools", async () => {
    for (const n of [1, 2, 17, 999]) {
      const a = await selectWinningTicket("fixed-seed", "item-x", n);
      const b = await selectWinningTicket("fixed-seed", "item-x", n);
      expect(a).toBe(b);
      expect(a).toBeGreaterThanOrEqual(1);
      expect(a).toBeLessThanOrEqual(n);
    }
  });
});

async function signedInitData(
  botToken: string,
  authDate: number,
  userJson: string,
): Promise<string> {
  const params = new URLSearchParams({
    auth_date: String(authDate),
    user: userJson,
    query_id: "q1",
  });
  const check = [...params.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
  const enc = new TextEncoder();
  const secret = await crypto.subtle.importKey(
    "raw",
    enc.encode("WebAppData"),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const key = await crypto.subtle.sign("HMAC", secret, enc.encode(botToken));
  const k2 = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const sig = await crypto.subtle.sign("HMAC", k2, enc.encode(check));
  const hash = [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
  params.set("hash", hash);
  return params.toString();
}

describe("initData hardening", () => {
  const token = "test-bot-token";
  const now = Math.floor(Date.now() / 1000);
  it("accepts valid fresh initData", async () => {
    const data = await signedInitData(token, now, JSON.stringify({ id: 42, first_name: "Joe" }));
    const r = await validateInitData(data, token, 300);
    expect(r.ok).toBe(true);
  });
  it("rejects future auth_date", async () => {
    const data = await signedInitData(
      token,
      now + 3600,
      JSON.stringify({ id: 42, first_name: "Joe" }),
    );
    const r = await validateInitData(data, token, 86400);
    expect(r).toEqual({ ok: false, reason: "future_auth_date" });
  });
  it("rejects malformed user JSON without throwing", async () => {
    const data = await signedInitData(token, now, "{not json");
    const r = await validateInitData(data, token, 300);
    expect(r).toEqual({ ok: false, reason: "malformed_user" });
  });
  it("rejects bad signature and stale", async () => {
    const data = await signedInitData(token, now, JSON.stringify({ id: 42, first_name: "Joe" }));
    expect((await validateInitData(data, "wrong-token", 300)).ok).toBe(false);
    const old = await signedInitData(
      token,
      now - 7200,
      JSON.stringify({ id: 42, first_name: "Joe" }),
    );
    expect(await validateInitData(old, token, 3600)).toEqual({ ok: false, reason: "stale" });
  });
});

describe("session exchange tokens", () => {
  it("issues, verifies, expires, and rejects tampering", async () => {
    const { token } = await issueSessionToken({ id: 7, first_name: "A" }, "bot", 1_000_000);
    await expect(verifySessionToken(token, "bot", 1_000_100)).resolves.toMatchObject({ id: 7 });
    await expect(verifySessionToken(token, "other-bot", 1_000_100)).resolves.toBeNull();
    await expect(verifySessionToken(token + "x", "bot", 1_000_100)).resolves.toBeNull();
    await expect(verifySessionToken(token, "bot", 1_000_000 + 13 * 3600)).resolves.toBeNull();
  });
});

describe("rate limiter", () => {
  it("allows up to the limit then blocks within the window", () => {
    const rl = new RateLimiter(3, 60_000);
    expect(rl.allow("k", 0)).toBe(true);
    expect(rl.allow("k", 1)).toBe(true);
    expect(rl.allow("k", 2)).toBe(true);
    expect(rl.allow("k", 3)).toBe(false);
    expect(rl.allow("other", 3)).toBe(true);
    expect(rl.allow("k", 61_000)).toBe(true);
  });
});

describe("manual top-up validation (no fake rails)", () => {
  it("accepts a manual request with reference", () => {
    const r = validateManualTopup({ manualMethod: "usdt", amountUsd: 50, reference: "txhash123" });
    expect(r.ok).toBe(true);
  });
  it("legacy usdt method maps to manual, still needs amount+reference", () => {
    expect(validateManualTopup({ amountUsd: 50, reference: "x" }, "usdt").ok).toBe(true);
    expect(validateManualTopup({}, "usdt")).toEqual({ ok: false, error: "invalid_amount" });
    expect(validateManualTopup({ amountUsd: 50 }, "irr")).toEqual({
      ok: false,
      error: "reference_required",
    });
  });
  it("bounds amounts and receipt URLs", () => {
    expect(validateManualTopup({ amountUsd: 0, reference: "x" }).ok).toBe(false);
    expect(validateManualTopup({ amountUsd: 1_000_000, reference: "x" }).ok).toBe(false);
    expect(
      validateManualTopup({ amountUsd: 10, reference: "x", receiptUrl: "http://evil.example" }).ok,
    ).toBe(false);
    expect(
      validateManualTopup({
        amountUsd: 10,
        reference: "x",
        receiptUrl: "https://example.com/r.png",
      }).ok,
    ).toBe(true);
  });
});

describe("Stars binding + bounds", () => {
  const req = { userId: "42", requestedStars: 100, status: "pending" };
  it("accepts exact payer/currency/amount", () => {
    expect(
      validateStarsBinding({ payerTelegramId: 42, currency: "XTR", totalAmount: 100 }, req).ok,
    ).toBe(true);
  });
  it("rejects payer, currency, amount, and non-pending mismatches", () => {
    expect(
      validateStarsBinding({ payerTelegramId: 43, currency: "XTR", totalAmount: 100 }, req).ok,
    ).toBe(false);
    expect(
      validateStarsBinding({ payerTelegramId: 42, currency: "USD", totalAmount: 100 }, req).ok,
    ).toBe(false);
    expect(
      validateStarsBinding({ payerTelegramId: 42, currency: "XTR", totalAmount: 99 }, req).ok,
    ).toBe(false);
    expect(
      validateStarsBinding(
        { payerTelegramId: 42, currency: "XTR", totalAmount: 100 },
        { ...req, status: "confirmed" },
      ).ok,
    ).toBe(false);
  });
  it("bounds star amounts", () => {
    expect(validateStarsAmount(undefined).ok).toBe(false); // item 16: no 100-star fallback
    expect(validateStarsAmount("100").ok).toBe(false);
    expect(validateStarsAmount(true).ok).toBe(false);
    expect(validateStarsAmount(0).ok).toBe(false);
    expect(validateStarsAmount(100_001).ok).toBe(false);
    expect(validateStarsAmount(1.5).ok).toBe(false);
  });
});

describe("withdrawal validation + state machines", () => {
  it("validates amount/method/destination", () => {
    expect(validateWithdrawal({ amountUsd: 25, method: "bank", destination: "IBAN..." }).ok).toBe(
      true,
    );
    expect(validateWithdrawal({ amountUsd: 25 }).ok).toBe(false);
    expect(validateWithdrawal({ amountUsd: -5, destination: "x" }).ok).toBe(false);
    expect(validateWithdrawal({ amountUsd: 25, method: "paypal", destination: "x" }).ok).toBe(
      false,
    );
  });
  it("terminal states never transition (exactly-once refund/paid)", () => {
    expect(canTransitionWithdrawal("pending", "paid")).toBe(true);
    expect(canTransitionWithdrawal("pending", "rejected")).toBe(true);
    expect(canTransitionWithdrawal("paid", "rejected")).toBe(false);
    expect(canTransitionWithdrawal("rejected", "paid")).toBe(false);
    expect(canTransitionTopup("pending", "confirmed")).toBe(true);
    expect(canTransitionTopup("confirmed", "rejected")).toBe(false);
    expect(canTransitionTopup("rejected", "confirmed")).toBe(false);
  });
});

describe("referral parsing + eligibility", () => {
  it("parses opaque codes and legacy ids", () => {
    expect(parseReferralParam("ref_abc123def456")).toEqual({ kind: "code", code: "abc123def456" });
    expect(parseReferralParam("ref_123456789")).toEqual({
      kind: "legacy_id",
      telegramId: 123456789,
    });
    expect(parseReferralParam("")).toBeNull();
    expect(parseReferralParam("ref_!!")).toBeNull();
    expect(parseReferralParam(undefined)).toBeNull();
  });
  it("only new, unattributed, non-self users are eligible", () => {
    const base = {
      accountAgeMs: 1000,
      alreadyReferred: false,
      hasActivity: false,
      isSelfReferral: false,
    };
    expect(isAttributionEligible(base).eligible).toBe(true);
    expect(isAttributionEligible({ ...base, isSelfReferral: true }).eligible).toBe(false);
    expect(isAttributionEligible({ ...base, alreadyReferred: true }).eligible).toBe(false);
    expect(isAttributionEligible({ ...base, hasActivity: true }).eligible).toBe(false);
    expect(isAttributionEligible({ ...base, accountAgeMs: 8 * 24 * 3600 * 1000 }).eligible).toBe(
      false,
    );
  });
});

describe("id/uuid validation", () => {
  it("uuids and idempotency keys", () => {
    expect(isUuid("123e4567-e89b-12d3-a456-426614174000")).toBe(true);
    expect(isUuid("not-a-uuid")).toBe(false);
    expect(isValidIdempotencyKey("12345678")).toBe(true);
    expect(isValidIdempotencyKey("short")).toBe(false);
    expect(isValidIdempotencyKey(undefined)).toBe(false);
  });
});

describe("Beta contract reconciliation", () => {
  it("manual top-up Beta methods + aliases normalize", () => {
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ method: "bank_transfer", amountUsd: 10, receiptReference: "r1" }, "bank_transfer"],
      [{ method: "crypto", amountUsd: 10, receiptReference: "r2" }, "crypto"],
      [{ method: "crypto_usdt", amountUsd: 10, receiptReference: "r3" }, "crypto_usdt"],
      [{ method: "crypto_bnb", amountUsd: 10, receiptReference: "r4" }, "crypto_bnb"],
      [{ method: "irr", amountUsd: 10, receiptReference: "r5" }, "irr"],
      [{ method: "other", amountUsd: 10, receiptReference: "r6", note: "cash" }, "other"],
    ];
    for (const [body, expected] of cases) {
      const r = validateManualTopup(
        body,
        typeof body.method === "string" ? body.method : undefined,
      );
      expect(r.ok).toBe(true);
      if (r.ok) {
        expect(r.value.manualMethod).toBe(expected);
        expect(r.value.reference).toBe(body.receiptReference);
      }
    }
  });
});
