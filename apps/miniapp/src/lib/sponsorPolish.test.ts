import { describe, expect, it } from "vitest";
import {
  DURATION_MAX_DAYS,
  DURATION_MIN_DAYS,
  NEW_SPONSOR_PRIZE_CAP_USD,
  PRIZE_MAX_USD,
  PRIZE_MIN_USD,
  DEFAULT_ECONOMICS,
  validateCampaignForm,
} from "./sponsor";
import {
  channelPostsPayload,
  DEFAULT_CHANNEL_POSTS,
  FALLBACK_TEMPLATES,
  nextChannelPostsState,
  normalizeAnalytics,
  normalizeChannelPosts,
  normalizeShareKit,
  normalizeTemplates,
  resolveTemplates,
  shareImageFileName,
  shareImageLines,
  templateFormPrefill,
  templateQuote,
  templateWithinCap,
  ticketsPerDayBarPcts,
} from "./sponsorPolish";

const campaign = {
  id: "c1",
  itemId: "i1",
  title: "Phone draw",
  prizeValueUsd: 100,
  endsAt: Date.UTC(2027, 0, 15, 12),
};

describe("campaign templates", () => {
  it("fallback presets respect every cap, including the new-sponsor cap", () => {
    expect(FALLBACK_TEMPLATES.length).toBeGreaterThan(0);
    for (const template of FALLBACK_TEMPLATES) {
      expect(template.prizeValueUsd).toBeGreaterThanOrEqual(PRIZE_MIN_USD);
      expect(template.prizeValueUsd).toBeLessThanOrEqual(PRIZE_MAX_USD);
      expect(template.prizeValueUsd).toBeLessThanOrEqual(NEW_SPONSOR_PRIZE_CAP_USD);
      expect(template.durationDays).toBeGreaterThanOrEqual(DURATION_MIN_DAYS);
      expect(template.durationDays).toBeLessThanOrEqual(DURATION_MAX_DAYS);
      expect(templateWithinCap(template, NEW_SPONSOR_PRIZE_CAP_USD)).toBe(true);
    }
  });

  it("quote comes from platform economics: $100 template, $1 tickets", () => {
    const growth = FALLBACK_TEMPLATES.find((t) => t.id === "growth")!;
    const quote = templateQuote(growth, { ...DEFAULT_ECONOMICS });
    expect(quote.ticketPriceUsd).toBe(1);
    expect(quote.ticketCount).toBe(130);
    expect(quote.threshold).toBe(100);
  });

  it("prefill maps prize/duration/category/tags and passes form validation", () => {
    const prefill = templateFormPrefill({
      id: "x", prizeValueUsd: 50, durationDays: 2, category: "Tech", tags: ["phone", "draw"],
    });
    expect(prefill).toEqual({
      prizeInput: "50", durationDays: 2, category: "Tech", tagsRaw: "phone, draw",
    });
    const result = validateCampaignForm(
      { title: "Phone draw", description: "", prizeUsd: Number(prefill.prizeInput),
        durationDays: prefill.durationDays, category: prefill.category!, tagsRaw: prefill.tagsRaw! },
      NEW_SPONSOR_PRIZE_CAP_USD,
    );
    expect(result.ok).toBe(true);
    // No category/tags on the template: form keeps whatever it already has.
    expect(templateFormPrefill(FALLBACK_TEMPLATES[0]).category).toBeUndefined();
    expect(templateFormPrefill(FALLBACK_TEMPLATES[0]).tagsRaw).toBeUndefined();
  });

  it("normalize drops out-of-range prizes, clamps duration, dedupes ids", () => {
    const parsed = normalizeTemplates({
      templates: [
        { id: "a", nameKey: "templateStarter", prizeValueUsd: 25, durationDays: 99, tags: ["#x", "x"] },
        { id: "a", prizeValueUsd: 30, durationDays: 3 },
        { id: "cheap", prizeValueUsd: 5, durationDays: 3 },
        { id: "huge", prizeValueUsd: 5000, durationDays: 3 },
        { prizeValueUsd: "75", durationDays: 0 },
        "junk",
        null,
      ],
    });
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toMatchObject({ id: "a", prizeValueUsd: 25, durationDays: 14, tags: ["x"] });
    expect(parsed[1]).toMatchObject({ prizeValueUsd: 75, durationDays: 1 });
  });

  it("above-cap server templates are kept for disabled display", () => {
    const [big] = normalizeTemplates({ templates: [{ id: "big", prizeValueUsd: 500, durationDays: 7 }] });
    expect(templateWithinCap(big, NEW_SPONSOR_PRIZE_CAP_USD)).toBe(false);
    expect(templateWithinCap(big, PRIZE_MAX_USD)).toBe(true);
  });

  it("missing/junk payloads resolve to the fallback presets", () => {
    for (const junk of [null, undefined, {}, { templates: [] }, { templates: "no" }, 42]) {
      expect(resolveTemplates(junk).map((t) => t.id)).toEqual(FALLBACK_TEMPLATES.map((t) => t.id));
    }
  });
});

describe("share kit", () => {
  it("local fallback: EN/FA post text contains link and prize", () => {
    const kit = normalizeShareKit(null, campaign, "My Channel");
    expect(kit.fromServer).toBe(false);
    expect(kit.shareLink).toBe("https://t.me/SpinLetbot?startapp=item_i1");
    for (const lang of ["en", "fa"] as const) {
      expect(kit.postText[lang]).toContain(kit.shareLink);
      expect(kit.postText[lang]).toContain("$100.00");
    }
    expect(kit.postText.fa).toMatch(/[\u0600-\u06FF]/);
    expect(kit.shareImage).toMatchObject({
      title: "Phone draw", prizeValueUsd: 100, ticketPriceUsd: 1, channelName: "My Channel",
    });
  });

  it("server kit wins when its post text carries link and prize", () => {
    const kit = normalizeShareKit({
      shareLink: "https://t.me/SpinLetbot?startapp=item_i1",
      postText: {
        en: "Win $100 here: https://t.me/SpinLetbot?startapp=item_i1",
        fa: "جایزه 100 دلار: https://t.me/SpinLetbot?startapp=item_i1",
      },
      shareImage: { title: "Phone draw", prizeValueUsd: 100, ticketPriceUsd: 1,
        endsAt: "2027-01-15T12:00:00Z", channelName: "My Channel" },
    }, campaign);
    expect(kit.fromServer).toBe(true);
    expect(kit.postText.en).toContain("Win $100");
    expect(kit.shareImage.endsAt).toBe(Date.UTC(2027, 0, 15, 12));
  });

  it("server text missing the link or prize falls back to local copy", () => {
    const kit = normalizeShareKit({
      shareLink: "https://example.com/raffle",
      postText: { en: "Win big, no link here", fa: "بدون لینک https://example.com/raffle" },
    }, campaign);
    expect(kit.fromServer).toBe(false);
    expect(kit.postText.en).toContain("https://example.com/raffle");
    expect(kit.postText.en).toContain("$100.00");
    expect(kit.postText.fa).toContain("$100.00");
  });

  it("non-https server link is ignored in favour of the deep link", () => {
    const kit = normalizeShareKit({ shareLink: "http://evil.example/x" }, campaign);
    expect(kit.shareLink).toBe("https://t.me/SpinLetbot?startapp=item_i1");
  });

  it("share image lines format prize/ticket/ends date per language", () => {
    const model = { title: "Phone draw", prizeValueUsd: 100, ticketPriceUsd: 1,
      endsAt: Date.UTC(2027, 0, 15, 12), channelName: "My Channel" };
    const en = shareImageLines(model, "en", "UTC");
    expect(en).toMatchObject({ prizeText: "$100.00", ticketText: "$1.00", channelText: "My Channel" });
    expect(en.endsText).toContain("2027");
    expect(en.endsText).toContain("Jan");
    const fa = shareImageLines(model, "fa", "UTC");
    expect(fa.endsText).toMatch(/[\u0600-\u06FF]/);
    // Unknown prize/date render as empty, never "undefined"/"Invalid Date".
    const bare = shareImageLines({ title: "X", ticketPriceUsd: 1 }, "en", "UTC");
    expect(bare.prizeText).toBe("");
    expect(bare.endsText).toBe("");
    expect(shareImageLines({ ...model, endsAt: Number.NaN }, "en").endsText).toBe("");
  });

  it("share image file name is a safe slug", () => {
    expect(shareImageFileName("Phone draw!")).toBe("raffle-campaign-phone-draw.png");
    expect(shareImageFileName("قرعه‌کشی")).toBe("raffle-campaign.png");
  });
});

describe("sponsor analytics", () => {
  const full = {
    views: 400, ticketsSold: 50,
    ticketsPerDay: [{ date: "2027-01-02", tickets: 20 }, { date: "2027-01-01", tickets: 30 }],
    conversion: 0.125, revenueUsd: 50, thresholdTicketCount: 100,
    revenueVsThresholdUsd: -50, projectedReimbursementUsd: 50,
    projectedSponsorShareUsd: 0, earningsHidden: false,
  };

  it("normalizes a full payload, sorting the daily series", () => {
    const a = normalizeAnalytics(full)!;
    expect(a.views).toBe(400);
    expect(a.ticketsPerDay.map((d) => d.date)).toEqual(["2027-01-01", "2027-01-02"]);
    expect(a.avgTicketsPerDay).toBe(25);
    expect(a.conversionPct).toBe(12.5);
    expect(a.thresholdProgressPct).toBe(50);
    expect(a.revenueVsThresholdUsd).toBe(-50);
    expect(a.earningsHidden).toBe(false);
  });

  it("conversion accepts percent form and derives when missing", () => {
    expect(normalizeAnalytics({ ...full, conversion: 12.5 })!.conversionPct).toBe(12.5);
    expect(normalizeAnalytics({ views: 200, ticketsSold: 50 })!.conversionPct).toBe(25);
  });

  it("conversion is null-safe: zero/unknown views never yield NaN", () => {
    expect(normalizeAnalytics({ views: 0, ticketsSold: 0 })!.conversionPct).toBeNull();
    expect(normalizeAnalytics({ ticketsSold: 5 })!.conversionPct).toBeNull();
    expect(normalizeAnalytics({ views: "junk", ticketsSold: 5 })!.conversionPct).toBeNull();
    expect(normalizeAnalytics({ views: 10, ticketsSold: 5, conversion: "junk" })!.conversionPct).toBe(50);
  });

  it("earningsHidden drops every money figure but keeps engagement", () => {
    const a = normalizeAnalytics({ ...full, earningsHidden: true })!;
    expect(a.earningsHidden).toBe(true);
    expect(a.revenueUsd).toBeNull();
    expect(a.revenueVsThresholdUsd).toBeNull();
    expect(a.projectedReimbursementUsd).toBeNull();
    expect(a.projectedSponsorShareUsd).toBeNull();
    expect(a.views).toBe(400);
    expect(a.ticketsSold).toBe(50);
    expect(a.thresholdProgressPct).toBe(50);
  });

  it("junk payloads normalize to null; partial payloads stay usable", () => {
    for (const junk of [null, undefined, {}, { error: "not_found" }, "no", []]) {
      expect(normalizeAnalytics(junk)).toBeNull();
    }
    const partial = normalizeAnalytics({ ticketsSold: 3, ticketsPerDay: "junk" })!;
    expect(partial.ticketsSold).toBe(3);
    expect(partial.ticketsPerDay).toEqual([]);
    expect(partial.avgTicketsPerDay).toBeNull();
    expect(partial.thresholdProgressPct).toBeNull();
  });

  it("daily bars scale to the busiest day and tolerate an all-zero series", () => {
    expect(ticketsPerDayBarPcts([{ date: "a", tickets: 10 }, { date: "b", tickets: 5 }]))
      .toEqual([100, 50]);
    expect(ticketsPerDayBarPcts([{ date: "a", tickets: 0 }])).toEqual([0]);
    expect(ticketsPerDayBarPcts([])).toEqual([]);
  });
});

describe("channel posts opt-in", () => {
  it("defaults are off, UI language, bot not verified", () => {
    expect(DEFAULT_CHANNEL_POSTS).toEqual({ optIn: false, language: "en", botAdminVerified: false });
    expect(normalizeChannelPosts(null)).toEqual(DEFAULT_CHANNEL_POSTS);
    expect(normalizeChannelPosts({}, "fa")).toEqual({ optIn: false, language: "fa", botAdminVerified: false });
    expect(normalizeChannelPosts({ optIn: "yes", language: "de", botAdminVerified: 1 }, "fa"))
      .toEqual({ optIn: false, language: "fa", botAdminVerified: false });
  });

  it("normalizes a real payload and builds the PUT body", () => {
    const state = normalizeChannelPosts({ optIn: true, language: "fa", botAdminVerified: true });
    expect(state).toEqual({ optIn: true, language: "fa", botAdminVerified: true });
    expect(channelPostsPayload(state)).toEqual({ optIn: true, language: "fa" });
  });

  it("turning on requires bot-admin; turning off always works", () => {
    const unverified = { optIn: false, language: "en" as const, botAdminVerified: false };
    expect(nextChannelPostsState(unverified, { optIn: true }).optIn).toBe(false);
    const verified = { ...unverified, botAdminVerified: true };
    expect(nextChannelPostsState(verified, { optIn: true }).optIn).toBe(true);
    const onButUnverified = { optIn: true, language: "en" as const, botAdminVerified: false };
    expect(nextChannelPostsState(onButUnverified, { optIn: false }).optIn).toBe(false);
    // A language change must not silently opt an already-on campaign out.
    expect(nextChannelPostsState(onButUnverified, { language: "fa" }))
      .toEqual({ optIn: true, language: "fa", botAdminVerified: false });
  });
});
