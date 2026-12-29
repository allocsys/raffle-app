import { describe, expect, it } from "vitest";
import {
  CAMPAIGN_TEMPLATES,
  TEMPLATE_CAPS,
  buildAnalytics,
  buildShareKit,
  earningsHiddenForStatus,
  templateWithinCaps,
} from "./sponsorPolish";

describe("campaign templates", () => {
  it("presets stay within existing caps (prize 10..1000, duration 1..14)", () => {
    expect(CAMPAIGN_TEMPLATES.map((t) => t.id)).toEqual(["starter", "standard", "headline"]);
    for (const template of CAMPAIGN_TEMPLATES) {
      expect(templateWithinCaps(template)).toBe(true);
      expect(template.prizeValueUsd).toBeGreaterThanOrEqual(TEMPLATE_CAPS.minPrizeUsd);
      expect(template.prizeValueUsd).toBeLessThanOrEqual(TEMPLATE_CAPS.maxPrizeUsd);
      expect(template.durationDays).toBeGreaterThanOrEqual(TEMPLATE_CAPS.minDurationDays);
      expect(template.durationDays).toBeLessThanOrEqual(TEMPLATE_CAPS.maxDurationDays);
      expect(template.suggestedTitle.length).toBeGreaterThan(0);
      expect(template.tags.length).toBeGreaterThan(0);
    }
  });
  it("only headline exceeds the new-sponsor cap, and says so", () => {
    for (const template of CAMPAIGN_TEMPLATES) {
      expect(template.requiresEstablishedSponsor).toBe(
        template.prizeValueUsd > TEMPLATE_CAPS.newSponsorMaxPrizeUsd,
      );
    }
  });
});

describe("buildAnalytics", () => {
  const base = {
    campaignStatus: "live",
    views: 400,
    ticketsSold: 100,
    ticketsPerDay: [
      { date: "2026-12-28", tickets: 60 },
      { date: "2026-12-29", tickets: 40 },
    ],
    revenueUsd: 100,
    thresholdTicketCount: 200,
    ticketPriceUsd: 1,
    projectedReimbursementUsd: 100,
    projectedSponsorShareUsd: 0,
  };
  it("conversion, tickets/day average, revenue vs threshold", () => {
    const analytics = buildAnalytics(base);
    expect(analytics.conversion).toBe(0.25);
    expect(analytics.averageTicketsPerDay).toBe(50);
    expect(analytics.revenueVsThreshold).toEqual({
      tickets: -100,
      usd: -100,
      thresholdRevenueUsd: 200,
      pctOfThreshold: 0.5,
    });
    expect(analytics.earningsHidden).toBe(false);
    expect(analytics.projectedReimbursementUsd).toBe(100);
  });
  it("conversion is null at zero views; average 0 with no sales days", () => {
    const analytics = buildAnalytics({ ...base, views: 0, ticketsSold: 0, ticketsPerDay: [] });
    expect(analytics.conversion).toBeNull();
    expect(analytics.averageTicketsPerDay).toBe(0);
  });
  it("earnings hidden until approved (pending_review/rejected)", () => {
    for (const status of ["pending_review", "rejected", "cancelled", "expired"]) {
      expect(earningsHiddenForStatus(status)).toBe(true);
      const analytics = buildAnalytics({ ...base, campaignStatus: status });
      expect(analytics.earningsHidden).toBe(true);
      expect(analytics.projectedReimbursementUsd).toBeNull();
      expect(analytics.projectedSponsorShareUsd).toBeNull();
    }
    for (const status of ["awaiting_escrow", "live", "settled", "refunded", "voided"]) {
      expect(earningsHiddenForStatus(status)).toBe(false);
    }
  });
});

describe("buildShareKit", () => {
  it("share link, EN/FA post text with link, share-image data", () => {
    const kit = buildShareKit({
      itemId: "item-9",
      botUsername: "@SpinLetbot",
      title: "Phone raffle",
      prizeValueUsd: 200,
      ticketPriceUsd: 1,
      endsAt: new Date("2027-01-05T00:00:00Z"),
      channelName: "@mychannel",
    });
    expect(kit.shareLink).toBe("https://t.me/SpinLetbot?startapp=campaign_item-9");
    expect(kit.postText.en).toContain("Phone raffle");
    expect(kit.postText.en).toContain(kit.shareLink);
    expect(kit.postText.fa).toContain("Phone raffle");
    expect(kit.postText.fa).toContain(kit.shareLink);
    expect(kit.shareImage).toEqual({
      title: "Phone raffle",
      prizeValueUsd: 200,
      ticketPriceUsd: 1,
      endsAt: new Date("2027-01-05T00:00:00Z").getTime(),
      channelName: "@mychannel",
    });
  });
});
