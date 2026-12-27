import { describe, expect, it } from "vitest";
import {
  CAMPAIGN_STATUSES,
  DEFAULT_SPONSOR_ECONOMICS,
  SPONSOR_STATUSES,
  VERIFICATION_CODE_PATTERN,
  canTransitionCampaign,
  generateVerificationCode,
  parseChannelInput,
  quoteCampaign,
  settleCampaignMath,
  sponsorCaps,
  validateCampaignInput,
  type SponsorEconomicsSettings,
} from "./sponsor";

const ECON = DEFAULT_SPONSOR_ECONOMICS;
const NEW_SPONSOR = { hasSuccessfulDraw: false };
const ESTABLISHED = { hasSuccessfulDraw: true };
const NOW = new Date("2026-12-27T00:00:00Z");

describe("DEFAULT_SPONSOR_ECONOMICS", () => {
  it("matches the plan defaults", () => {
    expect(ECON).toEqual({
      marginPct: 30,
      shareBps: 5000,
      minPrizeUsd: 10,
      maxPrizeUsd: 1000,
      newSponsorMaxPrizeUsd: 200,
      newSponsorWeeklyCap: 2,
      weeklyCap: 5,
      minDurationDays: 1,
      maxDurationDays: 14,
      escrowExpiryHours: 72,
      listingFeeUsd: 0,
    });
  });
});

describe("sponsorCaps", () => {
  it("caps new sponsors tighter than established ones", () => {
    expect(sponsorCaps(ECON, false)).toEqual({ maxPrizeUsd: 200, weeklyCap: 2 });
    expect(sponsorCaps(ECON, true)).toEqual({ maxPrizeUsd: 1000, weeklyCap: 5 });
  });

  it("never lets the new-sponsor cap exceed the global max", () => {
    const weird: SponsorEconomicsSettings = { ...ECON, newSponsorMaxPrizeUsd: 5000 };
    expect(sponsorCaps(weird, false).maxPrizeUsd).toBe(1000);
  });
});

describe("quoteCampaign", () => {
  it("$100 prize at $1: 130 tickets, threshold 100, 15/15 split, threshold net 0", () => {
    const q = quoteCampaign({ prizeValueUsd: 100, ticketPriceUsd: 1, economics: ECON });
    expect(q.ticketCount).toBe(130);
    expect(q.thresholdTicketCount).toBe(100); // ceil(100/1), NOT 77
    expect(q.escrowDueUsd).toBe(100);
    expect(q.selloutRevenueUsd).toBe(130);
    expect(q.reimbursementUsd).toBe(100);
    expect(q.surplusUsd).toBe(30);
    expect(q.sponsorShareUsd).toBe(15);
    expect(q.platformShareUsd).toBe(15);
    expect(q.sponsorSharePct).toBe(50);
    expect(q.projections.sellout).toEqual({
      ticketCount: 130,
      revenueUsd: 130,
      reimbursementUsd: 100,
      surplusUsd: 30,
      sponsorShareUsd: 15,
      platformShareUsd: 15,
      sponsorNetUsd: 15,
    });
    expect(q.projections.atThreshold).toEqual({
      ticketCount: 100,
      revenueUsd: 100,
      reimbursementUsd: 100,
      surplusUsd: 0,
      sponsorShareUsd: 0,
      platformShareUsd: 0,
      sponsorNetUsd: 0,
    });
  });

  it("$10 minimum prize at $1", () => {
    const q = quoteCampaign({ prizeValueUsd: 10, ticketPriceUsd: 1, economics: ECON });
    expect(q.ticketCount).toBe(13);
    expect(q.thresholdTicketCount).toBe(10);
    expect(q.selloutRevenueUsd).toBe(13);
    expect(q.reimbursementUsd).toBe(10);
    expect(q.sponsorShareUsd).toBe(1.5);
    expect(q.platformShareUsd).toBe(1.5);
    expect(q.projections.sellout.sponsorNetUsd).toBe(1.5);
    expect(q.projections.atThreshold.sponsorNetUsd).toBe(0);
  });

  it("$1000 maximum prize at $1", () => {
    const q = quoteCampaign({ prizeValueUsd: 1000, ticketPriceUsd: 1, economics: ECON });
    expect(q.ticketCount).toBe(1300);
    expect(q.thresholdTicketCount).toBe(1000);
    expect(q.escrowDueUsd).toBe(1000);
    expect(q.selloutRevenueUsd).toBe(1300);
    expect(q.sponsorShareUsd).toBe(150);
    expect(q.platformShareUsd).toBe(150);
    expect(q.projections.atThreshold.sponsorNetUsd).toBe(0);
  });

  it("odd cents prize $33.33: ceil counts, floored sponsor share", () => {
    const q = quoteCampaign({ prizeValueUsd: 33.33, ticketPriceUsd: 1, economics: ECON });
    expect(q.ticketCount).toBe(44); // ceil(43.329)
    expect(q.thresholdTicketCount).toBe(34); // ceil(33.33)
    expect(q.escrowDueUsd).toBe(33.33);
    expect(q.selloutRevenueUsd).toBe(44);
    expect(q.reimbursementUsd).toBe(33.33);
    expect(q.surplusUsd).toBe(10.67);
    expect(q.sponsorShareUsd).toBe(5.33); // floor(10.67 * 50%) to the cent
    expect(q.platformShareUsd).toBe(5.34); // platform keeps the odd cent
    expect(q.projections.sellout.sponsorNetUsd).toBe(5.33);
    // Threshold revenue overshoots the prize by 67c, so net is slightly > 0.
    expect(q.projections.atThreshold).toEqual({
      ticketCount: 34,
      revenueUsd: 34,
      reimbursementUsd: 33.33,
      surplusUsd: 0.67,
      sponsorShareUsd: 0.33,
      platformShareUsd: 0.34,
      sponsorNetUsd: 0.33,
    });
  });

  it("respects a non-$1 ticket price", () => {
    const q = quoteCampaign({ prizeValueUsd: 100, ticketPriceUsd: 5, economics: ECON });
    expect(q.ticketCount).toBe(26); // ceil(130/5)
    expect(q.thresholdTicketCount).toBe(20);
    expect(q.selloutRevenueUsd).toBe(130);
    expect(q.sponsorShareUsd).toBe(15);
  });

  it("exact-cent ticket price does not ceil past an exact multiple", () => {
    // 10 * 1.30 = 13.00 exactly; float math must not produce 131 tickets.
    const q = quoteCampaign({ prizeValueUsd: 10, ticketPriceUsd: 0.1, economics: ECON });
    expect(q.ticketCount).toBe(130);
    expect(q.thresholdTicketCount).toBe(100);
    expect(q.selloutRevenueUsd).toBe(13);
  });

  it("listing fee is added to escrow and deducted from sponsor net", () => {
    const econ = { ...ECON, listingFeeUsd: 2.5 };
    const q = quoteCampaign({ prizeValueUsd: 100, ticketPriceUsd: 1, economics: econ });
    expect(q.escrowDueUsd).toBe(102.5);
    expect(q.projections.sellout.sponsorNetUsd).toBe(12.5);
    expect(q.projections.atThreshold.sponsorNetUsd).toBe(-2.5);
  });

  it("custom margin/share economics", () => {
    const econ = { ...ECON, marginPct: 10, shareBps: 2500 };
    const q = quoteCampaign({ prizeValueUsd: 200, ticketPriceUsd: 2, economics: econ });
    expect(q.ticketCount).toBe(110); // ceil(220/2)
    expect(q.thresholdTicketCount).toBe(100);
    expect(q.surplusUsd).toBe(20);
    expect(q.sponsorShareUsd).toBe(5);
    expect(q.platformShareUsd).toBe(15);
    expect(q.sponsorSharePct).toBe(25);
  });

  it("defaults economics when omitted", () => {
    expect(quoteCampaign({ prizeValueUsd: 100, ticketPriceUsd: 1 }).ticketCount).toBe(130);
  });

  it("throws on invalid money inputs", () => {
    expect(() => quoteCampaign({ prizeValueUsd: 0, ticketPriceUsd: 1 })).toThrow(RangeError);
    expect(() => quoteCampaign({ prizeValueUsd: -5, ticketPriceUsd: 1 })).toThrow(RangeError);
    expect(() => quoteCampaign({ prizeValueUsd: 100, ticketPriceUsd: 0 })).toThrow(RangeError);
    expect(() => quoteCampaign({ prizeValueUsd: 33.333, ticketPriceUsd: 1 })).toThrow(RangeError);
    expect(() => quoteCampaign({ prizeValueUsd: Number.NaN, ticketPriceUsd: 1 })).toThrow(
      RangeError,
    );
    expect(() =>
      quoteCampaign({
        prizeValueUsd: 100,
        ticketPriceUsd: 1,
        economics: { ...ECON, shareBps: 10001 },
      }),
    ).toThrow(RangeError);
    expect(() =>
      quoteCampaign({
        prizeValueUsd: 100,
        ticketPriceUsd: 1,
        economics: { ...ECON, marginPct: 12.5 },
      }),
    ).toThrow(RangeError);
  });
});

describe("settleCampaignMath", () => {
  it("sellout split matches the quote", () => {
    expect(
      settleCampaignMath({ prizeValueUsd: 100, revenueUsd: 130, shareBps: 5000, listingFeeUsd: 0 }),
    ).toEqual({
      reimbursementUsd: 100,
      sponsorShareUsd: 15,
      platformShareUsd: 15,
      surplusUsd: 30,
      sponsorNetUsd: 15,
    });
  });

  it("revenue below prize: partial reimbursement, no shares", () => {
    expect(settleCampaignMath({ prizeValueUsd: 100, revenueUsd: 40, shareBps: 5000 })).toEqual({
      reimbursementUsd: 40,
      sponsorShareUsd: 0,
      platformShareUsd: 0,
      surplusUsd: 0,
      sponsorNetUsd: -60,
    });
  });

  it("zero revenue", () => {
    const s = settleCampaignMath({ prizeValueUsd: 100, revenueUsd: 0, shareBps: 5000 });
    expect(s.reimbursementUsd).toBe(0);
    expect(s.sponsorNetUsd).toBe(-100);
  });

  it("sponsor share floors to the cent; platform keeps the remainder", () => {
    // 1c surplus at 50% -> sponsor 0c, platform 1c.
    const penny = settleCampaignMath({ prizeValueUsd: 10, revenueUsd: 10.01, shareBps: 5000 });
    expect(penny.surplusUsd).toBe(0.01);
    expect(penny.sponsorShareUsd).toBe(0);
    expect(penny.platformShareUsd).toBe(0.01);
    // 3c surplus at 50% -> sponsor 1c, platform 2c.
    const three = settleCampaignMath({ prizeValueUsd: 10, revenueUsd: 10.03, shareBps: 5000 });
    expect(three.sponsorShareUsd).toBe(0.01);
    expect(three.platformShareUsd).toBe(0.02);
    // Odd bps: $10 surplus at 3333bps -> 3.333 floored to 3.33.
    const bps = settleCampaignMath({ prizeValueUsd: 10, revenueUsd: 20, shareBps: 3333 });
    expect(bps.sponsorShareUsd).toBe(3.33);
    expect(bps.platformShareUsd).toBe(6.67);
    // Shares always sum to the surplus.
    for (const s of [penny, three, bps]) {
      expect(Math.round((s.sponsorShareUsd + s.platformShareUsd) * 100)).toBe(
        Math.round(s.surplusUsd * 100),
      );
    }
  });

  it("listing fee only affects sponsor net", () => {
    const s = settleCampaignMath({
      prizeValueUsd: 100,
      revenueUsd: 100,
      shareBps: 5000,
      listingFeeUsd: 5,
    });
    expect(s.reimbursementUsd).toBe(100);
    expect(s.sponsorNetUsd).toBe(-5);
  });

  it("throws on invalid inputs", () => {
    expect(() => settleCampaignMath({ prizeValueUsd: 0, revenueUsd: 0, shareBps: 5000 })).toThrow(
      RangeError,
    );
    expect(() => settleCampaignMath({ prizeValueUsd: 10, revenueUsd: -1, shareBps: 5000 })).toThrow(
      RangeError,
    );
    expect(() =>
      settleCampaignMath({ prizeValueUsd: 10, revenueUsd: 10.001, shareBps: 5000 }),
    ).toThrow(RangeError);
    expect(() => settleCampaignMath({ prizeValueUsd: 10, revenueUsd: 10, shareBps: -1 })).toThrow(
      RangeError,
    );
  });
});

describe("parseChannelInput", () => {
  it.each([
    ["@mychannel", "mychannel"],
    ["mychannel", "mychannel"],
    ["https://t.me/mychannel", "mychannel"],
    ["http://t.me/mychannel", "mychannel"],
    ["t.me/mychannel", "mychannel"],
    ["www.t.me/mychannel", "mychannel"],
    ["https://www.t.me/mychannel", "mychannel"],
    ["https://t.me/mychannel/", "mychannel"],
    ["t.me/mychannel/", "mychannel"],
    ["https://t.me/mychannel?start=abc", "mychannel"],
    ["https://t.me/mychannel/?start=abc", "mychannel"],
    ["t.me/mychannel#frag", "mychannel"],
    ["  @mychannel  ", "mychannel"],
    ["HTTPS://T.ME/mychannel", "mychannel"],
    ["@My_Channel9", "My_Channel9"], // case preserved
    ["abcde", "abcde"], // minimum 5 chars
    ["a".repeat(32), "a".repeat(32)], // maximum 32 chars
  ])("accepts %s", (input, username) => {
    expect(parseChannelInput(input)).toEqual({ username, url: `https://t.me/${username}` });
  });

  it.each([
    "",
    "   ",
    "@",
    "@@mychannel",
    "abcd", // too short
    "a".repeat(33), // too long
    "1abcde", // must start with a letter
    "_abcde",
    "my-channel", // hyphen not allowed
    "my channel",
    "my.channel",
    "https://t.me/+AbCdEfGh", // invite link
    "t.me/+AbCdEfGh",
    "https://t.me/joinchat/AbCdEfGh",
    "t.me/joinchat",
    "@joinchat",
    "https://t.me/share",
    "t.me/addstickers",
    "@share",
    "https://example.com/mychannel", // non-t.me URL
    "https://telegram.me/mychannel",
    "https://t.me.evil.com/mychannel",
    "ftp://t.me/mychannel",
    "//t.me/mychannel",
    "t.me", // no username
    "https://t.me/",
    "https://t.me/mychannel/123", // post link, not channel root
    "foo/bar",
    "@my channel",
    "https://t.me/my%20channel",
  ])("rejects %s", (input) => {
    expect(parseChannelInput(input)).toBeNull();
  });

  it("rejects non-strings", () => {
    for (const bad of [undefined, null, 123, {}, [], true]) {
      expect(parseChannelInput(bad)).toBeNull();
    }
  });
});

describe("validateCampaignInput", () => {
  const valid = { title: "Big Giveaway", prizeValueUsd: 100, durationDays: 7 };

  it("accepts a minimal body and fills defaults", () => {
    expect(validateCampaignInput(valid, ECON, NEW_SPONSOR, NOW)).toEqual({
      ok: true,
      value: {
        title: "Big Giveaway",
        description: "",
        imageUrl: null,
        prizeValueUsd: 100,
        durationDays: 7,
        startsAt: null,
        category: null,
        tags: [],
      },
    });
  });

  it("normalises a full body (trim, slug, deduped tags, ISO startsAt)", () => {
    const result = validateCampaignInput(
      {
        title: "  Big Giveaway  ",
        description: "  Win stuff  ",
        imageUrl: "https://cdn.example.com/img.png",
        prizeValueUsd: 33.33,
        durationDays: 14,
        startsAt: "2026-12-28T12:00:00+03:00",
        category: "Tech Gadgets",
        tags: ["Phones", "phones", "giveaway"],
        unknownField: "ignored",
      },
      ECON,
      NEW_SPONSOR,
      NOW,
    );
    expect(result).toEqual({
      ok: true,
      value: {
        title: "Big Giveaway",
        description: "Win stuff",
        imageUrl: "https://cdn.example.com/img.png",
        prizeValueUsd: 33.33,
        durationDays: 14,
        startsAt: "2026-12-28T09:00:00.000Z",
        category: "tech-gadgets",
        tags: ["phones", "giveaway"],
      },
    });
  });

  it("rejects non-object bodies", () => {
    for (const bad of [null, undefined, "x", 42, []]) {
      expect(validateCampaignInput(bad, ECON, NEW_SPONSOR, NOW)).toEqual({
        ok: false,
        error: "invalid_body",
        field: "body",
      });
    }
  });

  it("title must be 1-200 chars after trim", () => {
    for (const title of ["", "   ", "x".repeat(201), 123, undefined]) {
      expect(validateCampaignInput({ ...valid, title }, ECON, NEW_SPONSOR, NOW)).toEqual({
        ok: false,
        error: "invalid_title",
        field: "title",
      });
    }
    expect(
      validateCampaignInput({ ...valid, title: "x".repeat(200) }, ECON, NEW_SPONSOR, NOW).ok,
    ).toBe(true);
  });

  it("description capped at 5000 chars", () => {
    expect(
      validateCampaignInput({ ...valid, description: "x".repeat(5000) }, ECON, NEW_SPONSOR, NOW).ok,
    ).toBe(true);
    expect(
      validateCampaignInput({ ...valid, description: "x".repeat(5001) }, ECON, NEW_SPONSOR, NOW),
    ).toEqual({ ok: false, error: "invalid_description", field: "description" });
    expect(validateCampaignInput({ ...valid, description: 5 }, ECON, NEW_SPONSOR, NOW).ok).toBe(
      false,
    );
  });

  it("imageUrl must be an https URL or null", () => {
    for (const imageUrl of [null, undefined, ""]) {
      const r = validateCampaignInput({ ...valid, imageUrl }, ECON, NEW_SPONSOR, NOW);
      expect(r.ok && r.value.imageUrl).toBeNull();
    }
    for (const imageUrl of [
      "http://cdn.example.com/img.png",
      "not-a-url",
      "//cdn.example.com/img.png",
      "https://user:pass@cdn.example.com/img.png",
      42,
    ]) {
      expect(validateCampaignInput({ ...valid, imageUrl }, ECON, NEW_SPONSOR, NOW)).toEqual({
        ok: false,
        error: "invalid_image_url",
        field: "imageUrl",
      });
    }
  });

  it("prize must be cents-exact within global min/max", () => {
    for (const prizeValueUsd of [9.99, 0, -10, 1000.01, 33.333, "100", Number.NaN, undefined]) {
      expect(validateCampaignInput({ ...valid, prizeValueUsd }, ECON, ESTABLISHED, NOW)).toEqual({
        ok: false,
        error: "invalid_prize_value",
        field: "prizeValueUsd",
      });
    }
    for (const prizeValueUsd of [10, 1000]) {
      expect(validateCampaignInput({ ...valid, prizeValueUsd }, ECON, ESTABLISHED, NOW).ok).toBe(
        true,
      );
    }
  });

  it("new sponsors hit sponsor_prize_cap_exceeded above $200, established do not", () => {
    expect(validateCampaignInput({ ...valid, prizeValueUsd: 200 }, ECON, NEW_SPONSOR, NOW).ok).toBe(
      true,
    );
    expect(
      validateCampaignInput({ ...valid, prizeValueUsd: 200.01 }, ECON, NEW_SPONSOR, NOW),
    ).toEqual({
      ok: false,
      error: "sponsor_prize_cap_exceeded",
      field: "prizeValueUsd",
    });
    expect(validateCampaignInput({ ...valid, prizeValueUsd: 500 }, ECON, ESTABLISHED, NOW).ok).toBe(
      true,
    );
    // Above the global max is invalid_prize_value even for a new sponsor.
    expect(
      validateCampaignInput({ ...valid, prizeValueUsd: 1500 }, ECON, NEW_SPONSOR, NOW),
    ).toEqual({
      ok: false,
      error: "invalid_prize_value",
      field: "prizeValueUsd",
    });
  });

  it("duration must be an integer within min/max days", () => {
    for (const durationDays of [1, 14]) {
      expect(validateCampaignInput({ ...valid, durationDays }, ECON, NEW_SPONSOR, NOW).ok).toBe(
        true,
      );
    }
    for (const durationDays of [0, 15, 1.5, "7", undefined]) {
      expect(validateCampaignInput({ ...valid, durationDays }, ECON, NEW_SPONSOR, NOW)).toEqual({
        ok: false,
        error: "invalid_duration",
        field: "durationDays",
      });
    }
  });

  it("startsAt must be a future ISO timestamp within 30 days", () => {
    const ok = validateCampaignInput(
      { ...valid, startsAt: "2027-01-26T00:00:00Z" }, // exactly 30 days out
      ECON,
      NEW_SPONSOR,
      NOW,
    );
    expect(ok.ok && ok.value.startsAt).toBe("2027-01-26T00:00:00.000Z");
    for (const startsAt of [
      "2026-12-26T23:59:59Z", // past
      "2026-12-27T00:00:00Z", // not strictly future
      "2027-01-26T00:00:01Z", // > 30 days
      "2026-12-28", // date only, no timezone
      "2026-12-28T10:00:00", // no timezone
      "2026-02-30T10:00:00Z", // rollover date
      "tomorrow",
      12345,
    ]) {
      expect(validateCampaignInput({ ...valid, startsAt }, ECON, NEW_SPONSOR, NOW)).toEqual({
        ok: false,
        error: "invalid_starts_at",
        field: "startsAt",
      });
    }
  });

  it("category is slug-normalised; unusable categories rejected", () => {
    const r = validateCampaignInput(
      { ...valid, category: "Home & Kitchen" },
      ECON,
      NEW_SPONSOR,
      NOW,
    );
    expect(r.ok && r.value.category).toBe("home-kitchen");
    for (const category of ["!!!", 42]) {
      expect(validateCampaignInput({ ...valid, category }, ECON, NEW_SPONSOR, NOW)).toEqual({
        ok: false,
        error: "invalid_category",
        field: "category",
      });
    }
  });

  it("tags: max 10 raw entries, slugs, deduped", () => {
    const ten = Array.from({ length: 10 }, (_, i) => `tag${i}`);
    expect(validateCampaignInput({ ...valid, tags: ten }, ECON, NEW_SPONSOR, NOW).ok).toBe(true);
    for (const tags of [[...ten, "tag10"], ["ok", "!!!"], [42], "phones"]) {
      expect(validateCampaignInput({ ...valid, tags }, ECON, NEW_SPONSOR, NOW)).toEqual({
        ok: false,
        error: "invalid_tags",
        field: "tags",
      });
    }
  });
});

describe("campaign transitions", () => {
  it("status consts match the plan/migration values", () => {
    expect(SPONSOR_STATUSES).toEqual(["pending", "verified", "rejected", "banned"]);
    expect(CAMPAIGN_STATUSES).toEqual([
      "pending_review",
      "awaiting_escrow",
      "rejected",
      "cancelled",
      "expired",
      "live",
      "settled",
      "refunded",
      "voided",
    ]);
  });

  it("allows the happy path pending_review -> awaiting_escrow -> live -> settled", () => {
    const path = ["pending_review", "awaiting_escrow", "live", "settled"];
    for (let i = 0; i < path.length - 1; i++) {
      expect(canTransitionCampaign(path[i]!, path[i + 1]!), `${path[i]} -> ${path[i + 1]}`).toBe(
        true,
      );
    }
    expect(canTransitionCampaign("pending_review", "rejected")).toBe(true); // admin rejects
    expect(canTransitionCampaign("pending_review", "cancelled")).toBe(true); // sponsor withdraws
    expect(canTransitionCampaign("awaiting_escrow", "expired")).toBe(true); // escrow timeout
    expect(canTransitionCampaign("awaiting_escrow", "cancelled")).toBe(true);
    expect(canTransitionCampaign("live", "refunded")).toBe(true); // below threshold
    expect(canTransitionCampaign("live", "voided")).toBe(true); // admin void
  });

  it("rejects skips, backwards, self, terminal and unknown transitions", () => {
    for (const [from, to] of [
      ["pending_review", "live"], // must pass review + escrow first
      ["pending_review", "settled"],
      ["pending_review", "expired"],
      ["pending_review", "voided"],
      ["awaiting_escrow", "settled"],
      ["awaiting_escrow", "refunded"],
      ["awaiting_escrow", "rejected"],
      ["live", "pending_review"],
      ["live", "awaiting_escrow"],
      ["live", "cancelled"],
      ["live", "expired"],
      ["settled", "live"],
      ["refunded", "live"],
      ["voided", "live"],
      ["rejected", "pending_review"],
      ["cancelled", "pending_review"],
      ["expired", "awaiting_escrow"],
      ["live", "live"],
      ["bogus", "live"],
      ["live", "bogus"],
      ["", ""],
    ] as const) {
      expect(canTransitionCampaign(from, to), `${from} -> ${to}`).toBe(false);
    }
  });
});

describe("generateVerificationCode", () => {
  it("matches RAFFLE-XXXXXX with unambiguous chars", () => {
    for (let i = 0; i < 200; i++) {
      const code = generateVerificationCode();
      expect(code).toMatch(VERIFICATION_CODE_PATTERN);
      expect(code).toMatch(/^RAFFLE-[A-HJ-KM-NP-Z2-9]{6}$/);
      expect(code.slice("RAFFLE-".length)).not.toMatch(/[01OIL]/);
    }
  });

  it("is effectively unique across calls", () => {
    const codes = new Set(Array.from({ length: 500 }, () => generateVerificationCode()));
    expect(codes.size).toBeGreaterThan(490);
  });
});
