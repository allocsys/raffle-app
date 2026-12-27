// Item 16: schema validation -- coercion/unknown/malformed rejection and
// Beta payload compatibility (accepted shapes stay accepted).
import { describe, expect, it } from "vitest";
import {
  parseSchemaBody,
  parseStrictJsonBody,
  parseStrictQueryInt,
  validateSchema,
} from "./schema";
import { reviewBody, TOPUP_APPROVE_SCHEMA } from "@/api/routes/adminQueues";
import { ITEM_WRITE_SCHEMA } from "@/api/routes/adminItems";
import { STARS_QUOTE_SCHEMA, TOPUP_SCHEMA, WITHDRAWAL_SCHEMA } from "@/api/routes/wallet";
import {
  validateManualTopup,
  validateRialTopup,
  validateRialWithdrawal,
  validateStarsAmount,
  validateWithdrawal,
} from "@/lib/payments/validation";
import { parseAdjustBalance, parseBan, parseBroadcast } from "@/lib/adminControl";
import { parseLimitsUpdate, parsePaymentConfigUpdate, EMPTY_PAYMENT_CONFIG } from "@/lib/gapfill";
import { parsePreferencesUpdate } from "@/lib/notificationPrefs";

const req = (text: string) => ({ text: async () => text });

describe("strict JSON body parsing", () => {
  it("malformed JSON is invalid_json, empty only when allowed", async () => {
    expect(await parseStrictJsonBody(req("{oops"))).toEqual({ ok: false, error: "invalid_json" });
    expect(await parseStrictJsonBody(req("[1,2]"))).toEqual({ ok: false, error: "invalid_json" });
    expect(await parseStrictJsonBody(req('"x"'))).toEqual({ ok: false, error: "invalid_json" });
    expect(await parseStrictJsonBody(req(""))).toEqual({ ok: false, error: "invalid_json" });
    expect(await parseStrictJsonBody(req(""), { allowEmpty: true })).toEqual({
      ok: true,
      body: {},
      empty: true,
    });
    expect(await parseStrictJsonBody(req(" {} "), { allowEmpty: true })).toMatchObject({
      ok: true,
    });
  });
});

describe("reviewBody (admin approve/reject)", () => {
  it("malformed JSON 400s instead of approving with defaults", async () => {
    const r = await reviewBody({ req: req("{amountUsd:") }, TOPUP_APPROVE_SCHEMA);
    expect(r.error).toBe("invalid_json");
  });
  it("empty body and {} still approve with defaults; note/reason both work", async () => {
    expect((await reviewBody({ req: req("") }, TOPUP_APPROVE_SCHEMA)).error).toBeNull();
    expect((await reviewBody({ req: req("{}") }, TOPUP_APPROVE_SCHEMA)).error).toBeNull();
    expect((await reviewBody({ req: req('{"reason":"no"}') })).note).toBe("no");
    expect((await reviewBody({ req: req('{"note":"ok"}') })).note).toBe("ok");
  });
  it("Beta rial approve {amountRial, amountUsd, note} is accepted", async () => {
    const r = await reviewBody(
      { req: req(JSON.stringify({ amountRial: 5_000_000, amountUsd: 1.25, note: "seen" })) },
      TOPUP_APPROVE_SCHEMA,
    );
    expect(r.error).toBeNull();
    expect(r.body.amountRial).toBe(5_000_000);
  });
  it("coerced amounts and unknown fields are rejected", async () => {
    for (const body of [
      { amountUsd: "10" },
      { amountUsd: true },
      { amountUsd: "0x10" },
      { amountRial: "0x10" },
      { amountRial: 1.5 },
      { amountRial: true },
      { note: 42 },
      { surprise: 1 },
    ]) {
      const r = await reviewBody({ req: req(JSON.stringify(body)) }, TOPUP_APPROVE_SCHEMA);
      expect(r.error, JSON.stringify(body)).not.toBeNull();
    }
    // Digit-string rial stays accepted (bigint wire format).
    const ok = await reviewBody(
      { req: req(JSON.stringify({ amountRial: "5000000" })) },
      TOPUP_APPROVE_SCHEMA,
    );
    expect(ok.error).toBeNull();
  });
});

describe("coercion rejection across validators", () => {
  it("money amounts must be JSON numbers", () => {
    for (const bad of ["10", "0x10", true, null, [10], { v: 10 }]) {
      expect(validateManualTopup({ amountUsd: bad, receiptReference: "r" }).ok).toBe(false);
      expect(validateWithdrawal({ amountUsd: bad, destination: "d" }).ok).toBe(false);
      expect(parseAdjustBalance({ amountUsd: bad, reason: "x" }).ok).toBe(false);
    }
    expect(validateStarsAmount("100").ok).toBe(false);
    expect(validateStarsAmount(true).ok).toBe(false);
    expect(validateStarsAmount(undefined).ok).toBe(false); // no fallback
  });
  it("booleans must be JSON booleans", () => {
    expect(parseBan({ banned: "true" }).ok).toBe(false);
    expect(parseBan({ banned: 1 }).ok).toBe(false);
    expect(parsePreferencesUpdate({ marketing: "true" }).ok).toBe(false);
    expect(validateSchema({ isFeatured: "true" }, ITEM_WRITE_SCHEMA).ok).toBe(false);
    expect(validateSchema({ isFeatured: 1 }, ITEM_WRITE_SCHEMA).ok).toBe(false);
  });
  it("unknown fields are rejected everywhere", () => {
    expect(parseBroadcast({ title: "t", body: "b", extra: 1 }).ok).toBe(false);
    expect(parseAdjustBalance({ amountUsd: 5, reason: "x", extra: 1 }).ok).toBe(false);
    expect(parseBan({ banned: true, extra: 1 }).ok).toBe(false);
    expect(
      validateSchema(
        { quantity: 2, extra: 1 },
        {
          quantity: "integer",
          idempotencyKey: "string",
        },
      ).ok,
    ).toBe(false);
    expect(validateSchema({ method: "stars", amountStars: 5, extra: 1 }, TOPUP_SCHEMA).ok).toBe(
      false,
    );
  });
  it("strict query ints reject hex/float/space forms", () => {
    expect(parseStrictQueryInt("30", { min: 1, max: 365 })).toBe(30);
    for (const bad of ["0x10", "1.5", " 10", "10 ", "+10", "-1", "1e2", ""]) {
      expect(parseStrictQueryInt(bad, { min: 1, max: 365 }), bad).toBeNull();
    }
    expect(parseStrictQueryInt(undefined, { fallback: 30 })).toBe(30);
  });
});

describe("Beta payload compatibility", () => {
  it("limits, broadcast, adjust-balance, ban, payment-config", () => {
    expect(
      parseLimitsUpdate(
        { dailyDepositLimitUsd: 50, dailyTicketSpendLimitUsd: null },
        { dailyDepositLimitUsd: null, dailyTicketSpendLimitUsd: null },
      ).ok,
    ).toBe(true);
    expect(parseBroadcast({ title: "Hi", body: "All" }).ok).toBe(true);
    expect(parseBroadcast({ title: "Hi", body: "All", idempotencyKey: "key-12345" }).ok).toBe(true);
    expect(parseAdjustBalance({ amountUsd: -5.5, reason: "fix" }).ok).toBe(true);
    expect(parseBan({ banned: true, reason: "abuse" }).ok).toBe(true);
    expect(
      parsePaymentConfigUpdate(
        {
          paymentInstructions: { bank_transfer: "IBAN ...", rial: "card ..." },
          supportUrl: "https://example.com/support",
          supportTelegramUsername: "@support_bot",
          termsUrl: null,
        },
        EMPTY_PAYMENT_CONFIG,
      ).ok,
    ).toBe(true);
  });
  it("topup / withdrawal / stars shapes", () => {
    expect(
      validateSchema(
        { amountUsd: 25, method: "bank_transfer", receiptReference: "r1", note: "n" },
        TOPUP_SCHEMA,
      ).ok,
    ).toBe(true);
    expect(
      validateManualTopup({
        amountUsd: 25,
        method: "bank_transfer",
        receiptReference: "r1",
        note: "n",
      }).ok,
    ).toBe(true);
    expect(
      validateSchema({ method: "irr", amountRial: 5_000_000, receiptReference: "r2" }, TOPUP_SCHEMA)
        .ok,
    ).toBe(true);
    expect(
      validateRialTopup({ method: "irr", amountRial: 5_000_000, receiptReference: "r2" }).ok,
    ).toBe(true);
    expect(validateSchema({ method: "stars", amountStars: 100 }, TOPUP_SCHEMA).ok).toBe(true);
    expect(validateSchema({ amountStars: 100 }, STARS_QUOTE_SCHEMA).ok).toBe(true);
    expect(
      validateSchema(
        {
          currency: "IRR",
          amountRial: 20_000_000,
          method: "irr",
          destination: "card",
          idempotencyKey: "k-123456",
        },
        WITHDRAWAL_SCHEMA,
      ).ok,
    ).toBe(true);
    expect(
      validateRialWithdrawal({
        currency: "IRR",
        amountRial: 20_000_000,
        method: "irr",
        destination: "card",
      }).ok,
    ).toBe(true);
    expect(validateWithdrawal({ amountUsd: 20, method: "bank", destination: "IBAN" }).ok).toBe(
      true,
    );
  });
  it("item create / buy / kyc / settings shapes", async () => {
    expect(
      validateSchema(
        {
          title: "Phone",
          description: "d",
          imageUrl: null,
          valueUsd: 500,
          marginPct: 15,
          ticketPriceUsd: 1,
          ticketCountOverride: null,
          endsAt: "2027-01-01T00:00:00.000Z",
          category: "tech",
          tags: ["phone"],
          isFeatured: false,
          startsAt: null,
        },
        ITEM_WRITE_SCHEMA,
      ).ok,
    ).toBe(true);
    const buy = await parseSchemaBody(
      req(JSON.stringify({ quantity: 3, idempotencyKey: "k-123456" })),
      {
        quantity: { type: "integer", error: "invalid_quantity" },
        idempotencyKey: { type: "string", nullable: true },
      },
    );
    expect(buy.ok).toBe(true);
    const buyBad = await parseSchemaBody(req(JSON.stringify({ quantity: "3" })), {
      quantity: { type: "integer", error: "invalid_quantity" },
    });
    expect(buyBad).toMatchObject({ ok: false, error: "invalid_quantity" });
  });
});
