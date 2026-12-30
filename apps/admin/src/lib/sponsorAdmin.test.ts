import { describe, expect, it } from "vitest";
import {
  campaignActionBody,
  campaignQuote,
  DEFAULT_ECONOMICS,
  economicsChangedBody,
  economicsInputs,
  filterCampaigns,
  filterSponsors,
  normalizeCampaign,
  normalizeCampaigns,
  normalizeEconomics,
  normalizeEscrowStatus,
  normalizeSponsor,
  normalizeSponsors,
  resolveCampaignQuote,
  sortCampaigns,
  sortSponsors,
  sponsorActionBody,
  validateEconomics,
} from "./sponsorAdmin";

describe("sponsor normalizer", () => {
  it("maps canonical shape with nested channel", () => {
    const sponsors = normalizeSponsors({
      sponsors: [
        {
          id: 3,
          channel: { title: "Crypto Daily", username: "@cryptodaily", avatarUrl: "https://x/a.jpg", subscriberCount: 12000 },
          status: "pending",
          campaignsRun: 2,
          earningsUsd: 45.5,
          userId: 99,
          verifyMethod: "bot_admin",
          createdAt: "2026-12-27T00:00:00Z",
        },
      ],
    });
    expect(sponsors).toHaveLength(1);
    expect(sponsors[0]).toMatchObject({
      id: "3",
      channelTitle: "Crypto Daily",
      channelUsername: "cryptodaily",
      subscriberCount: 12000,
      status: "pending",
      campaignsCount: 2,
      earningsUsd: 45.5,
      ownerLabel: "#99",
    });
  });

  it("tolerates snake_case, status aliases, banned flag, bare arrays, missing id", () => {
    const sponsors = normalizeSponsors([
      { id: "a", channel_title: "News", channel_username: "news", subscriber_count: "500", status: "approved" },
      { id: "b", title: "Spam", status: "verified", banned: true },
      { title: "no id" },
      { id: "c", status: "something_new" },
    ]);
    expect(sponsors.map((s) => s.status)).toEqual(["verified", "banned", "unknown"]);
    expect(sponsors[0].subscriberCount).toBe(500);
    expect(normalizeSponsor(null)).toBeNull();
    expect(normalizeSponsors({})).toEqual([]);
    expect(normalizeSponsors(null)).toEqual([]);
  });

  it("sorts pending first and filters by status + search", () => {
    const sponsors = normalizeSponsors([
      { id: "1", channelTitle: "Alpha", status: "verified" },
      { id: "2", channelTitle: "Beta", channelUsername: "beta_chan", status: "pending" },
      { id: "3", channelTitle: "Gamma", status: "banned" },
    ]);
    expect(sortSponsors(sponsors).map((s) => s.id)).toEqual(["2", "1", "3"]);
    expect(filterSponsors(sponsors, "pending", "").map((s) => s.id)).toEqual(["2"]);
    expect(filterSponsors(sponsors, "all", "BETA_CHAN").map((s) => s.id)).toEqual(["2"]);
    expect(filterSponsors(sponsors, "all", "zzz")).toEqual([]);
  });
});

describe("campaign normalizer", () => {
  it("maps canonical shape with nested sponsor, quote and escrow", () => {
    const campaigns = normalizeCampaigns({
      campaigns: [
        {
          id: "c1",
          title: "$100 cash raffle",
          imageUrl: "https://x/p.jpg",
          prizeUsd: 100,
          durationDays: 7,
          status: "awaiting_escrow",
          sponsor: { id: 3, channelTitle: "Crypto Daily", username: "cryptodaily", avatarUrl: "https://x/a.jpg" },
          escrow: { status: "submitted", amountUsd: 100, receiptRef: "TRX-123" },
          quote: { ticketCount: 130, thresholdTickets: 100, sponsorShareBps: 5000 },
        },
      ],
    });
    expect(campaigns[0]).toMatchObject({
      id: "c1",
      prizeUsd: 100,
      durationDays: 7,
      status: "awaiting_escrow",
      sponsorId: "3",
      sponsorTitle: "Crypto Daily",
      escrowStatus: "submitted",
      escrowAmountUsd: 100,
      escrowReceiptRef: "TRX-123",
      ticketCount: 130,
      thresholdTickets: 100,
      sharePercent: 50,
    });
  });

  it("reads the backend's receipt-under-review status as submitted", () => {
    const c = normalizeCampaign({ id: 4, title: "D", status: "awaiting_escrow", escrowStatus: "pending_review" });
    expect(c?.escrowStatus).toBe("submitted");
  });

  it("tolerates aliases and derives only safe escrow display values", () => {
    const pending = normalizeCampaign({ id: 1, title: "A", status: "pending", prize_value_usd: "50" });
    expect(pending).toMatchObject({ status: "pending_review", escrowStatus: "none", prizeUsd: 50 });
    const approved = normalizeCampaign({ id: 2, title: "B", status: "approved" });
    expect(approved).toMatchObject({ status: "awaiting_escrow", escrowStatus: "awaiting" });
    const live = normalizeCampaign({ id: 3, title: "C", status: "active", escrow_status: "locked" });
    expect(live).toMatchObject({ status: "live", escrowStatus: "locked" });
    expect(normalizeEscrowStatus("weird", "live")).toBe("unknown");
    expect(normalizeCampaign({ title: "no id" })).toBeNull();
  });

  it("sorts review queue first and filters by status + search", () => {
    const campaigns = normalizeCampaigns([
      { id: "1", title: "Live one", status: "live" },
      { id: "2", title: "Escrow one", status: "awaiting_escrow", escrowReceiptRef: "R-9" },
      { id: "3", title: "Review one", status: "pending_review" },
      { id: "4", title: "Gone", status: "cancelled" },
    ]);
    expect(sortCampaigns(campaigns).map((c) => c.id)).toEqual(["3", "2", "1", "4"]);
    expect(filterCampaigns(campaigns, "awaiting_escrow", "").map((c) => c.id)).toEqual(["2"]);
    expect(filterCampaigns(campaigns, "all", "r-9").map((c) => c.id)).toEqual(["2"]);
    expect(filterCampaigns(campaigns, "paused", "")).toEqual([]);
  });
});

describe("action bodies follow existing admin patterns", () => {
  it("approve {note}, reject {reason}, ban {reason}, unban {}", () => {
    expect(sponsorActionBody("approve", " ok ")).toEqual({ note: "ok" });
    expect(sponsorActionBody("approve")).toEqual({ note: undefined });
    expect(sponsorActionBody("reject", "not a channel admin")).toEqual({ reason: "not a channel admin" });
    expect(sponsorActionBody("ban", "spam")).toEqual({ reason: "spam" });
    expect(sponsorActionBody("ban")).toEqual({ reason: undefined });
    expect(sponsorActionBody("unban")).toEqual({});
    expect(campaignActionBody("reject-escrow", "fake")).toEqual({ reason: "fake" });
    expect(campaignActionBody("void", "fraud")).toEqual({ reason: "fraud" });
    expect(campaignActionBody("release-share")).toEqual({});
    expect(campaignActionBody("approve", "go")).toEqual({ note: "go" });
    expect(campaignActionBody("reject", "prize unclear")).toEqual({ reason: "prize unclear" });
    expect(campaignActionBody("confirm-escrow")).toEqual({ note: undefined });
  });
});

describe("campaign quote (corrected threshold)", () => {
  it("$100 prize: 130 tickets, threshold 100, sponsor net $0 at threshold", () => {
    const quote = campaignQuote(100);
    expect(quote.ticketCount).toBe(130);
    expect(quote.thresholdTickets).toBe(100);
    expect(quote.escrowDueUsd).toBe(100);
    expect(quote.selloutRevenueUsd).toBe(130);
    expect(quote.surplusUsd).toBe(30);
    expect(quote.sponsorShareUsd).toBe(15);
    expect(quote.platformShareUsd).toBe(15);
    expect(quote.sponsorNetAtThresholdUsd).toBe(0);
  });

  it("honours margin/share/price/fee overrides and rounds up ticket counts", () => {
    const quote = campaignQuote(10, { marginPercent: 30, sharePercent: 50, listingFeeUsd: 2 });
    expect(quote.ticketCount).toBe(13);
    expect(quote.thresholdTickets).toBe(10);
    expect(quote.escrowDueUsd).toBe(12);
    const pricey = campaignQuote(100, { ticketPriceUsd: 2 });
    expect(pricey.ticketCount).toBe(65);
    expect(pricey.thresholdTickets).toBe(50);
  });

  it("resolveCampaignQuote prefers backend figures and flags derivation", () => {
    const withQuote = normalizeCampaign({
      id: "1", title: "A", prizeUsd: 100, ticketCount: 130, thresholdTickets: 100, escrowAmountUsd: 100,
    })!;
    expect(resolveCampaignQuote(withQuote)?.derived).toBe(false);
    expect(resolveCampaignQuote(normalizeCampaign({ id: "4", title: "D", prizeUsd: 100 })!)).toBeNull();
    const bare = normalizeCampaign({ id: "2", title: "B", prizeUsd: 100, ticketPriceUsd: 1 })!;
    const resolved = resolveCampaignQuote(bare)!;
    expect(resolved.derived).toBe(true);
    expect(resolved.thresholdTickets).toBe(100);
    expect(resolveCampaignQuote(normalizeCampaign({ id: "3", title: "C" })!)).toBeNull();
  });
});

describe("economics settings", () => {
  it("defaults when settings carry no economics fields", () => {
    const { economics, present } = normalizeEconomics({ settings: { usdToTomanRate: 50000 } });
    expect(economics).toEqual(DEFAULT_ECONOMICS);
    expect(Object.values(present).every((p) => p === false)).toBe(true);
  });

  it("reads flat keys, nested economics, aliases and bps", () => {
    const flat = normalizeEconomics({ settings: { sponsorMarginPercent: 25, listingFeeUsd: 1.5 } });
    expect(flat.economics.sponsorMarginPercent).toBe(25);
    expect(flat.economics.listingFeeUsd).toBe(1.5);
    expect(flat.present.sponsorMarginPercent).toBe(true);
    expect(flat.present.sponsorSharePercent).toBe(false);

    const nested = normalizeEconomics({
      settings: { economics: { sponsorShareBps: 4000, maxPrizeUsd: 500, newSponsorCapUsd: 100 } },
    });
    expect(nested.economics.sponsorSharePercent).toBe(40);
    expect(nested.economics.maxPrizeUsd).toBe(500);
    expect(nested.economics.newSponsorCapUsd).toBe(100);
  });

  it("validates ranges and cross-field sanity", () => {
    const good = economicsInputs(DEFAULT_ECONOMICS);
    expect(validateEconomics(good)).toEqual({ ok: true, value: DEFAULT_ECONOMICS });
    expect(validateEconomics({ ...good, sponsorMarginPercent: "91" }).ok).toBe(false);
    expect(validateEconomics({ ...good, sponsorSharePercent: "-1" }).ok).toBe(false);
    expect(validateEconomics({ ...good, sponsorSharePercent: "101" }).ok).toBe(false);
    expect(validateEconomics({ ...good, minPrizeUsd: "1000", maxPrizeUsd: "1000" }).ok).toBe(false);
    expect(validateEconomics({ ...good, minDurationDays: "0" }).ok).toBe(false);
    expect(validateEconomics({ ...good, maxDurationDays: "15" }).ok).toBe(false);
    expect(validateEconomics({ ...good, minDurationDays: "7", maxDurationDays: "3" }).ok).toBe(false);
    expect(validateEconomics({ ...good, minDurationDays: "1.5" }).ok).toBe(false);
    expect(validateEconomics({ ...good, newSponsorCapUsd: "5" }).ok).toBe(false); // below min prize
    expect(validateEconomics({ ...good, newSponsorCapUsd: "2000" }).ok).toBe(false); // above max prize
    expect(validateEconomics({ ...good, listingFeeUsd: "abc" }).ok).toBe(false);
    expect(validateEconomics({ ...good, listingFeeUsd: "" }).ok).toBe(false);
  });

  it("changed-body only sends fields the admin actually changed", () => {
    expect(economicsChangedBody(DEFAULT_ECONOMICS, DEFAULT_ECONOMICS)).toEqual({});
    expect(
      economicsChangedBody(DEFAULT_ECONOMICS, { ...DEFAULT_ECONOMICS, sponsorMarginPercent: 25, maxPrizeUsd: 500 }),
    ).toEqual({ sponsorEconomics: { marginPct: 25, maxPrizeUsd: 500 } });
  });
});
