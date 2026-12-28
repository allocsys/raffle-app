import { describe, expect, it } from "vitest";
import {
  campaignDeepLink,
  campaignSalesProgress,
  channelPostVariants,
  canPayEscrowFromWallet,
  channelPostText,
  channelUrl,
  isHttpsUrl,
  mapCampaignStatus,
  mapSponsorStatus,
  mergeCampaignStats,
  mergeSponsorProfile,
  normalizeCampaign,
  normalizeCampaigns,
  normalizeEscrowed,
  normalizeItemSponsor,
  normalizeSponsor,
  normalizeSponsorProfile,
  parseChannelUsername,
  parseTags,
  projectedShareUsd,
  quoteCampaign,
  sponsorEarningsSummary,
  sponsorPrizeCapUsd,
  sponsorProfileFromSummary,
  validateCampaignForm,
  validateManualEscrow,
  type CampaignFormInput,
} from "./sponsor";

describe("quoteCampaign (PR #83 economics)", () => {
  it("$100 prize, $1 tickets: 130 tickets, threshold 100", () => {
    const q = quoteCampaign(100);
    expect(q.ticketCount).toBe(130);
    expect(q.threshold).toBe(100);
    expect(q.escrowDueUsd).toBe(100);
    expect(q.ticketPriceUsd).toBe(1);
    expect(q.marginPct).toBe(30);
  });

  it("sellout: sponsor $100 back + $15 share, platform $15", () => {
    const q = quoteCampaign(100);
    expect(q.selloutRevenueUsd).toBe(130);
    expect(q.selloutSurplusUsd).toBe(30);
    expect(q.selloutSponsorShareUsd).toBe(15);
    expect(q.selloutPlatformShareUsd).toBe(15);
    expect(q.selloutSponsorTotalUsd).toBe(115);
    expect(q.selloutSponsorNetUsd).toBe(15);
  });

  it("at threshold: sponsor fully reimbursed, net $0, platform $0", () => {
    const q = quoteCampaign(100);
    expect(q.thresholdRevenueUsd).toBe(100);
    expect(q.thresholdSponsorTotalUsd).toBe(100);
    expect(q.thresholdSponsorNetUsd).toBe(0);
    expect(q.thresholdPlatformShareUsd).toBe(0);
  });

  it("below threshold: escrow back in full, net $0", () => {
    const q = quoteCampaign(100);
    expect(q.refundEscrowBackUsd).toBe(100);
    expect(q.refundSponsorNetUsd).toBe(0);
  });

  it("bounds: $10 and $1000 prizes", () => {
    expect(quoteCampaign(10)).toMatchObject({ ticketCount: 13, threshold: 10, escrowDueUsd: 10 });
    expect(quoteCampaign(1000)).toMatchObject({
      ticketCount: 1300,
      threshold: 1000,
      selloutSponsorShareUsd: 150,
      selloutPlatformShareUsd: 150,
    });
  });

  it("ceil rounding: non-divisible prize", () => {
    // $10.50 -> ceil(13.65) = 14 tickets, threshold ceil(10.5) = 11.
    const q = quoteCampaign(10.5);
    expect(q.ticketCount).toBe(14);
    expect(q.threshold).toBe(11);
    expect(q.selloutRevenueUsd).toBe(14);
    // Surplus $3.50 split evenly.
    expect(q.selloutSponsorShareUsd).toBe(1.75);
    expect(q.selloutPlatformShareUsd).toBe(1.75);
    // At threshold revenue $11 covers the $10.50 escrow plus $0.50 surplus.
    expect(q.thresholdSponsorTotalUsd).toBe(10.75);
    expect(q.thresholdSponsorNetUsd).toBe(0.25);
  });

  it("odd-cent surplus: sponsor share floored to the cent", () => {
    // $15 prize -> ceil(19.5) = 20 tickets, surplus $5.00 -> $2.50 each.
    expect(quoteCampaign(15).selloutSponsorShareUsd).toBe(2.5);
    // $25.01 -> ceil(32.513) = 33 tickets, revenue $33, surplus $7.99,
    // sponsor floor($3.995) = $3.99, platform keeps the remainder cent.
    const q = quoteCampaign(25.01);
    expect(q.ticketCount).toBe(33);
    expect(q.selloutSurplusUsd).toBe(7.99);
    expect(q.selloutSponsorShareUsd).toBe(3.99);
    expect(q.selloutPlatformShareUsd).toBe(4);
    expect(q.selloutSponsorShareUsd + q.selloutPlatformShareUsd).toBeCloseTo(q.selloutSurplusUsd);
  });

  it("other ticket prices use the same formula", () => {
    const q = quoteCampaign(100, 2);
    expect(q.ticketCount).toBe(65);
    expect(q.threshold).toBe(50);
    expect(q.selloutSponsorNetUsd).toBe(15);
    expect(q.thresholdSponsorNetUsd).toBe(0);
  });

  it("degenerate inputs never produce NaN/negative counts", () => {
    for (const prize of [0, -5, Number.NaN]) {
      const q = quoteCampaign(prize);
      expect(q.ticketCount).toBe(0);
      expect(q.threshold).toBe(0);
      expect(q.escrowDueUsd).toBe(0);
    }
    expect(quoteCampaign(50, 0).ticketPriceUsd).toBe(1);
  });
});

describe("parseChannelUsername", () => {
  it("accepts bare, @, and t.me forms", () => {
    expect(parseChannelUsername("mychannel")).toBe("mychannel");
    expect(parseChannelUsername("@mychannel")).toBe("mychannel");
    expect(parseChannelUsername("  @My_Channel1 ")).toBe("My_Channel1");
    expect(parseChannelUsername("t.me/mychannel")).toBe("mychannel");
    expect(parseChannelUsername("https://t.me/mychannel")).toBe("mychannel");
    expect(parseChannelUsername("http://telegram.me/mychannel/123")).toBe("mychannel");
    expect(parseChannelUsername("https://t.me/mychannel?start=1")).toBe("mychannel");
  });

  it("rejects invalid usernames", () => {
    for (const bad of ["", "   ", "@ab", "1channel", "has space", "bad-dash", "t.me/", "@", "a".repeat(33)]) {
      expect(parseChannelUsername(bad)).toBeNull();
    }
  });

  it("channelUrl builds https t.me links only for valid usernames", () => {
    expect(channelUrl("@mychannel")).toBe("https://t.me/mychannel");
    expect(channelUrl("nope!")).toBeNull();
    expect(channelUrl(undefined)).toBeNull();
  });
});

describe("status mapping", () => {
  it("sponsor statuses incl. aliases", () => {
    expect(mapSponsorStatus("pending")).toBe("pending");
    expect(mapSponsorStatus("under_review")).toBe("pending");
    expect(mapSponsorStatus("verified")).toBe("approved");
    expect(mapSponsorStatus(" Approved ")).toBe("approved");
    expect(mapSponsorStatus("rejected")).toBe("rejected");
    expect(mapSponsorStatus("banned")).toBe("banned");
    expect(mapSponsorStatus("suspended")).toBe("banned");
    expect(mapSponsorStatus("whatever")).toBe("unknown");
    expect(mapSponsorStatus(undefined)).toBe("unknown");
  });

  it("campaign statuses incl. aliases", () => {
    expect(mapCampaignStatus("pending_review")).toBe("pending_review");
    expect(mapCampaignStatus("pending")).toBe("pending_review");
    expect(mapCampaignStatus("awaiting_escrow")).toBe("awaiting_escrow");
    expect(mapCampaignStatus("approved")).toBe("awaiting_escrow");
    expect(mapCampaignStatus("live")).toBe("live");
    expect(mapCampaignStatus("open")).toBe("live");
    expect(mapCampaignStatus("paused")).toBe("paused");
    expect(mapCampaignStatus("cancelled")).toBe("cancelled");
    expect(mapCampaignStatus("canceled")).toBe("cancelled");
    expect(mapCampaignStatus("completed")).toBe("completed");
    expect(mapCampaignStatus("refunded")).toBe("refunded");
    expect(mapCampaignStatus("rejected")).toBe("rejected");
    expect(mapCampaignStatus("expired")).toBe("expired");
    expect(mapCampaignStatus("???")).toBe("unknown");
  });
});

describe("normalizeSponsor", () => {
  it("null/absent sponsor", () => {
    expect(normalizeSponsor({ sponsor: null })).toBeNull();
    expect(normalizeSponsor(null)).toBeNull();
    expect(normalizeSponsor({})).toBeNull();
    expect(normalizeSponsor({ error: "not_found" })).toBeNull();
  });

  it("canonical payload", () => {
    const s = normalizeSponsor({
      sponsor: {
        id: 7,
        status: "pending",
        channelUsername: "@mychannel",
        channelTitle: "My Channel",
        avatarUrl: "https://cdn.example/a.jpg",
        subscriberCount: 12345,
        campaignsRun: 3,
        prizesPaidUsd: 250,
        verificationCode: "RAFFLE-1234",
      },
    });
    expect(s).toMatchObject({
      id: "7",
      status: "pending",
      channelUsername: "mychannel",
      channelTitle: "My Channel",
      subscriberCount: 12345,
      campaignsRun: 3,
      prizesPaidUsd: 250,
      verificationCode: "RAFFLE-1234",
    });
  });

  it("aliases + note + direct (unwrapped) payload", () => {
    const s = normalizeSponsor({
      status: "rejected",
      username: "mychannel",
      title: "Chan",
      subscribers: "900",
      rejectionReason: "Channel too new",
    });
    expect(s?.status).toBe("rejected");
    expect(s?.subscriberCount).toBe(900);
    expect(s?.note).toBe("Channel too new");
  });
});

describe("sponsorPrizeCapUsd", () => {
  const base = { status: "approved" as const };
  it("new sponsor capped at $200", () => {
    expect(sponsorPrizeCapUsd(null)).toBe(200);
    expect(sponsorPrizeCapUsd(base)).toBe(200);
    expect(sponsorPrizeCapUsd({ ...base, campaignsRun: 0, prizesPaidUsd: 0 })).toBe(200);
  });
  it("established signals lift the cap to $1000", () => {
    expect(sponsorPrizeCapUsd({ ...base, hasSuccessfulDraw: true })).toBe(1000);
    expect(sponsorPrizeCapUsd({ ...base, campaignsRun: 1 })).toBe(1000);
    expect(sponsorPrizeCapUsd({ ...base, prizesPaidUsd: 50 })).toBe(1000);
    const completed = normalizeCampaigns({ campaigns: [{ id: "c1", title: "T", status: "completed" }] });
    expect(sponsorPrizeCapUsd(base, completed)).toBe(1000);
    const refunded = normalizeCampaigns({ campaigns: [{ id: "c1", title: "T", status: "refunded" }] });
    expect(sponsorPrizeCapUsd(base, refunded)).toBe(200);
  });
});

describe("normalizeCampaign(s)", () => {
  it("canonical payload with server quote", () => {
    const c = normalizeCampaign({
      campaign: {
        id: "c1",
        itemId: "i9",
        title: "iPhone draw",
        prizeValueUsd: 100,
        durationDays: 7,
        status: "awaiting_escrow",
        expiresAt: "2026-12-30T00:00:00Z",
        quote: { ticketCount: 130, threshold: 100, escrowDueUsd: 100 },
      },
    });
    expect(c?.status).toBe("awaiting_escrow");
    expect(c?.quote?.ticketCount).toBe(130);
    expect(c?.escrowDueUsd).toBe(100);
    expect(c?.escrowExpiresAt).toBe(Date.parse("2026-12-30T00:00:00Z"));
  });

  it("computes a local quote when the server sends none", () => {
    const c = normalizeCampaign({ id: "c2", title: "T", prizeValueUsd: 50, status: "pending_review" });
    expect(c?.quote).toMatchObject({ ticketCount: 65, threshold: 50, escrowDueUsd: 50 });
    expect(c?.escrowDueUsd).toBe(50);
  });

  it("list shapes + junk filtering", () => {
    expect(normalizeCampaigns({ campaigns: [{ id: "a", title: "A" }, null, 42, {}] })).toHaveLength(1);
    expect(normalizeCampaigns([{ id: "a", title: "A" }])).toHaveLength(1);
    expect(normalizeCampaigns(null)).toEqual([]);
    expect(normalizeCampaigns({ campaigns: "nope" })).toEqual([]);
  });

  it("held share fields", () => {
    const c = normalizeCampaign({ id: "c3", title: "T", status: "completed", heldShareUsd: 12.5 });
    expect(c?.shareHeld).toBe(true);
    expect(c?.heldShareUsd).toBe(12.5);
    const d = normalizeCampaign({ id: "c4", title: "T", status: "live", shareHeld: true });
    expect(d?.shareHeld).toBe(true);
    expect(d?.heldShareUsd).toBeUndefined();
  });

  it("tags from array or comma string, deduped, #-stripped", () => {
    expect(normalizeCampaign({ id: "c", title: "T", tags: ["#tech", "tech", " phones "] })?.tags).toEqual([
      "tech",
      "phones",
    ]);
    expect(parseTags("a, b,,#c")).toEqual(["a", "b", "c"]);
  });
});

describe("mergeCampaignStats", () => {
  const campaign = normalizeCampaign({
    id: "c1",
    title: "T",
    prizeValueUsd: 100,
    status: "live",
    ticketsSold: 10,
  })!;

  it("merges defined fields, keeps list values otherwise", () => {
    const merged = mergeCampaignStats(campaign, {
      stats: { ticketsSold: 120, entries: 90, revenueUsd: 120, projectedShareUsd: 10 },
    });
    expect(merged.stats).toMatchObject({
      ticketsSold: 120,
      entries: 90,
      revenueUsd: 120,
      sponsorShareUsd: 10,
    });
    expect(merged.title).toBe("T");
  });

  it("tolerates wrapped/full-campaign and junk payloads", () => {
    expect(mergeCampaignStats(campaign, null)).toBe(campaign);
    expect(mergeCampaignStats(campaign, {})).toBe(campaign);
    const merged = mergeCampaignStats(campaign, { campaign: { ticketsSold: 5, shareLink: "https://t.me/x" } });
    expect(merged.stats?.ticketsSold).toBe(5);
    expect(merged.shareLink).toBe("https://t.me/x");
  });

  it("projected share: server value wins, else computed, 0 below threshold", () => {
    expect(projectedShareUsd(campaign)).toBe(0); // 10 sold < threshold 100
    const at120 = mergeCampaignStats(campaign, { stats: { ticketsSold: 120 } });
    expect(projectedShareUsd(at120)).toBe(10); // surplus $20, half to sponsor
    const server = mergeCampaignStats(campaign, { stats: { ticketsSold: 120, sponsorShareUsd: 9 } });
    expect(projectedShareUsd(server)).toBe(9);
  });
});

describe("item sponsor + escrowed", () => {
  it("normalizes the public sponsor block, null for platform items", () => {
    expect(normalizeItemSponsor(null)).toBeNull();
    expect(normalizeItemSponsor(undefined)).toBeNull();
    expect(normalizeItemSponsor({})).toBeNull();
    expect(
      normalizeItemSponsor({
        channelTitle: "Chan",
        username: "@mychannel",
        avatarUrl: "https://cdn.example/a.jpg",
        subscriberCount: 5000,
        campaignsRun: 2,
        prizesPaidUsd: 180,
      }),
    ).toMatchObject({ channelTitle: "Chan", username: "mychannel", campaignsRun: 2 });
  });

  it("escrowed: explicit flag wins, else escrowStatus", () => {
    expect(normalizeEscrowed({ escrowed: true })).toBe(true);
    expect(normalizeEscrowed({ escrowed: false, escrowStatus: "locked" })).toBe(false);
    expect(normalizeEscrowed({ escrowStatus: "locked" })).toBe(true);
    expect(normalizeEscrowed({ escrowStatus: "awaiting" })).toBe(false);
    expect(normalizeEscrowed({})).toBe(false);
  });
});

describe("validateCampaignForm", () => {
  const valid: CampaignFormInput = {
    title: "iPhone 16 draw",
    description: "Win it",
    prizeUsd: 100,
    durationDays: 7,
    category: "Tech",
    tagsRaw: "phone, apple",
  };

  it("accepts a valid form and returns parsed tags", () => {
    expect(validateCampaignForm(valid, 200)).toEqual({ ok: true, tags: ["phone", "apple"] });
  });

  it("optional description/image/category/tags may be empty", () => {
    expect(
      validateCampaignForm({ ...valid, description: "", category: "", tagsRaw: "" }, 200).ok,
    ).toBe(true);
  });

  it("flags each bad field", () => {
    const result = validateCampaignForm(
      { title: "x", description: "y".repeat(1001), prizeUsd: 5, durationDays: 30, category: "c".repeat(41), tagsRaw: "a,b,c,d,e,f,g,h,i" },
      200,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors).toEqual(
        expect.arrayContaining(["title", "description", "prizeRange", "duration", "category", "tags"]),
      );
    }
  });

  it("prize range vs new-sponsor cap are distinct errors", () => {
    const capped = validateCampaignForm({ ...valid, prizeUsd: 500 }, 200);
    expect(capped.ok).toBe(false);
    if (!capped.ok) expect(capped.errors).toEqual(["prizeCap"]);
    expect(validateCampaignForm({ ...valid, prizeUsd: 500 }, 1000).ok).toBe(true);
    const over = validateCampaignForm({ ...valid, prizeUsd: 1001 }, 1000);
    if (!over.ok) expect(over.errors).toEqual(["prizeRange"]);
    expect(validateCampaignForm({ ...valid, prizeUsd: 10 }, 200).ok).toBe(true);
    expect(validateCampaignForm({ ...valid, prizeUsd: 9.99 }, 200).ok).toBe(false);
  });

  it("duration must be an integer 1-14", () => {
    for (const d of [0, 15, 2.5, Number.NaN]) {
      expect(validateCampaignForm({ ...valid, durationDays: d }, 200).ok).toBe(false);
    }
    expect(validateCampaignForm({ ...valid, durationDays: 1 }, 200).ok).toBe(true);
    expect(validateCampaignForm({ ...valid, durationDays: 14 }, 200).ok).toBe(true);
  });

  it("image URL must be https", () => {
    expect(isHttpsUrl("https://cdn.example/i.jpg")).toBe(true);
    expect(isHttpsUrl("http://cdn.example/i.jpg")).toBe(false);
    expect(isHttpsUrl("javascript:alert(1)")).toBe(false);
    expect(isHttpsUrl("not a url")).toBe(false);
  });
});

describe("escrow validation", () => {
  it("manual receipt required, note bounded", () => {
    expect(validateManualEscrow("TXN-123", "")).toEqual([]);
    expect(validateManualEscrow("  ", "")).toEqual(["receipt"]);
    expect(validateManualEscrow("x".repeat(121), "y".repeat(501))).toEqual(["receipt", "note"]);
  });

  it("wallet balance check", () => {
    expect(canPayEscrowFromWallet(100, 100)).toBe(true);
    expect(canPayEscrowFromWallet(99.99, 100)).toBe(false);
    expect(canPayEscrowFromWallet(null, 100)).toBe(false);
  });
});

describe("share kit", () => {
  it("deep link prefers backend link, falls back to bot startapp", () => {
    expect(campaignDeepLink({ shareLink: "https://t.me/SpinLetbot?startapp=item_9", id: "c1" })).toBe(
      "https://t.me/SpinLetbot?startapp=item_9",
    );
    expect(campaignDeepLink({ itemId: "i9", id: "c1" })).toBe(
      "https://t.me/SpinLetbot?startapp=item_i9",
    );
    expect(campaignDeepLink({ shareLink: "http://evil.example", id: "c1" })).toBe(
      "https://t.me/SpinLetbot?startapp=item_c1",
    );
    expect(campaignDeepLink({ id: "" })).toBe("https://t.me/SpinLetbot");
  });

  it("channel post text EN/FA includes title, prize, link", () => {
    const en = channelPostText("en", { title: "iPhone draw", prizeValueUsd: 100 }, "https://t.me/x");
    expect(en).toContain("iPhone draw");
    expect(en).toContain("$100.00");
    expect(en).toContain("https://t.me/x");
    const fa = channelPostText("fa", { title: "iPhone draw", prizeValueUsd: 100 }, "https://t.me/x");
    expect(fa).toContain("قرعه‌کشی");
    expect(fa).toContain("https://t.me/x");
    expect(channelPostText("en", { title: "T" }, "https://t.me/x")).not.toContain("Prize:");
  });
});

describe("normalizeSponsorProfile", () => {
  it("canonical { sponsor, campaigns } payload", () => {
    const profile = normalizeSponsorProfile(
      {
        sponsor: {
          channelTitle: "My Channel",
          username: "@mychannel",
          avatarUrl: "https://cdn.example/a.jpg",
          subscriberCount: 5000,
          campaignsRun: 3,
          prizesPaidUsd: 180,
        },
        campaigns: [
          { id: "c1", itemId: "i1", title: "Phone draw", prizeValueUsd: 100, status: "live", ticketsSold: 40, ticketsTotal: 130 },
          { id: "i2", title: "Watch draw", status: "completed" },
          { junk: true },
        ],
      },
      "mychannel",
    );
    expect(profile).toMatchObject({
      channelTitle: "My Channel",
      username: "mychannel",
      subscriberCount: 5000,
      campaignsRun: 3,
      prizesPaidUsd: 180,
    });
    expect(profile?.campaigns).toHaveLength(2);
    expect(profile?.campaigns[0]).toMatchObject({ itemId: "i1", status: "live" });
    expect(profile?.campaigns[0].stats?.ticketsSold).toBe(40);
  });
  it("aliases: profile wrapper, nested stats, items list, snake_case", () => {
    const profile = normalizeSponsorProfile({
      profile: { channel_title: "Chan", channel_username: "chan_name", subscribers: "1200" },
      items: [{ id: 7, title: "Draw", prize: 50 }],
    });
    expect(profile).toMatchObject({ channelTitle: "Chan", username: "chan_name", subscriberCount: 1200 });
    expect(profile?.campaigns[0].id).toBe("7");
    expect(profile?.campaignsRun).toBe(1); // derived from list when absent
  });
  it("junk / error bodies return null; bare username fallback still profiles", () => {
    expect(normalizeSponsorProfile(null)).toBeNull();
    expect(normalizeSponsorProfile({ error: "not_found" })).toBeNull();
    expect(normalizeSponsorProfile("nope")).toBeNull();
    expect(normalizeSponsorProfile({}, "mychannel")).toMatchObject({ username: "mychannel", campaigns: [] });
  });
  it("summary fallback + merge never overwrites fetched fields", () => {
    const summary = { channelTitle: "Summary Chan", username: "mychannel", subscriberCount: 10 };
    expect(sponsorProfileFromSummary(summary, "mychannel")).toMatchObject({
      channelTitle: "Summary Chan",
      campaigns: [],
    });
    const merged = mergeSponsorProfile(
      { username: "mychannel", subscriberCount: 99, campaigns: [] },
      summary,
    );
    expect(merged.subscriberCount).toBe(99);
    expect(merged.channelTitle).toBe("Summary Chan");
  });
});

describe("campaignSalesProgress", () => {
  const base = normalizeCampaign({
    id: "c1", title: "Phone", prizeValueUsd: 100, status: "live",
    ticketsSold: 40, ticketsTotal: 130, threshold: 100,
  })!;
  it("sold/total + sold/threshold + tick position", () => {
    const p = campaignSalesProgress(base)!;
    expect(p.soldPct).toBeCloseTo(30.77, 1);
    expect(p.thresholdPct).toBe(40);
    expect(p.thresholdTickPct).toBeCloseTo(76.92, 1);
    expect(p.thresholdMet).toBe(false);
    expect(p.toThreshold).toBe(60);
  });
  it("threshold met clamps percentages", () => {
    const p = campaignSalesProgress(mergeCampaignStats(base, { stats: { ticketsSold: 140 } }))!;
    expect(p.soldPct).toBe(100);
    expect(p.thresholdPct).toBe(100);
    expect(p.thresholdMet).toBe(true);
    expect(p.toThreshold).toBe(0);
  });
  it("null without sales figures; quote supplies total/threshold", () => {
    const noStats = normalizeCampaign({ id: "c2", title: "X", prizeValueUsd: 100, status: "live" })!;
    expect(campaignSalesProgress(noStats)).toBeNull();
    const soldOnly = mergeCampaignStats(noStats, { stats: { ticketsSold: 65 } });
    const p = campaignSalesProgress(soldOnly)!;
    expect(p.total).toBe(130);
    expect(p.threshold).toBe(100);
  });
});

describe("sponsorEarningsSummary", () => {
  const mk = (raw: Record<string, unknown>) => normalizeCampaign(raw)!;
  it("sums earned / locked / pending defensively by status", () => {
    const campaigns = [
      // completed: share $15 credited
      mk({ id: "1", title: "A", prizeValueUsd: 100, status: "completed", ticketsSold: 130, ticketsTotal: 130 }),
      // live above threshold: escrow $50 locked, projected share $5 pending
      mk({ id: "2", title: "B", prizeValueUsd: 50, status: "live", ticketsSold: 60, ticketsTotal: 65 }),
      // awaiting escrow: nothing locked yet
      mk({ id: "3", title: "C", prizeValueUsd: 80, status: "awaiting_escrow" }),
      // refunded: escrow returned, contributes nothing
      mk({ id: "4", title: "D", prizeValueUsd: 30, status: "refunded", ticketsSold: 5 }),
    ];
    expect(sponsorEarningsSummary(campaigns)).toEqual({
      totalEarnedUsd: 15,
      escrowLockedUsd: 50,
      pendingShareUsd: 5,
    });
  });
  it("held share counts as pending, not earned; explicit fields win", () => {
    const held = mk({
      id: "1", title: "A", prizeValueUsd: 100, status: "completed",
      ticketsSold: 130, heldShareUsd: 15, shareHeld: true,
    });
    expect(sponsorEarningsSummary([held])).toEqual({
      totalEarnedUsd: 0,
      escrowLockedUsd: 0,
      pendingShareUsd: 15,
    });
    const explicit = mk({
      id: "2", title: "B", prizeValueUsd: 50, status: "live",
      escrowLockedUsd: 42, pendingShareUsd: 7, ticketsSold: 10,
    });
    expect(sponsorEarningsSummary([explicit])).toEqual({
      totalEarnedUsd: 0,
      escrowLockedUsd: 42,
      pendingShareUsd: 7,
    });
  });
  it("sponsor aggregates win over campaign sums; empty is zeros", () => {
    expect(sponsorEarningsSummary([])).toEqual({
      totalEarnedUsd: 0, escrowLockedUsd: 0, pendingShareUsd: 0,
    });
    expect(
      sponsorEarningsSummary([], { totalEarnedUsd: 200, escrowLockedUsd: 90, pendingShareUsd: 12 }),
    ).toEqual({ totalEarnedUsd: 200, escrowLockedUsd: 90, pendingShareUsd: 12 });
  });
});

describe("share kit variants", () => {
  const campaign = {
    title: "iPhone draw",
    prizeValueUsd: 100,
    endsAt: 1_700_000_000_000 + 2 * 86_400_000,
    stats: { ticketsSold: 120, ticketsTotal: 130 },
  };
  const now = 1_700_000_000_000;
  it("EN: short / prize / deadline all carry title + link", () => {
    const variants = channelPostVariants("en", campaign, "https://t.me/x", now);
    expect(variants.map((v) => v.kind)).toEqual(["short", "prize", "deadline"]);
    for (const v of variants) {
      expect(v.text).toContain("iPhone draw");
      expect(v.text).toContain("https://t.me/x");
    }
    expect(variants[0].text.split("\n")).toHaveLength(2);
    expect(variants[1].text).toBe(channelPostText("en", campaign, "https://t.me/x"));
    expect(variants[2].text).toContain("Only 2 days left");
    expect(variants[2].text).toContain("Only 10 tickets left");
  });
  it("FA variants with Persian digits; no invented deadline without endsAt", () => {
    const fa = channelPostVariants("fa", campaign, "https://t.me/x", now);
    expect(fa[2].text).toContain("۲ روز");
    expect(fa[2].text).toContain("۱۰ بلیت");
    const noEnd = channelPostVariants("en", { title: "T" }, "https://t.me/x", now);
    expect(noEnd[2].text).toContain("before it closes");
    expect(noEnd[2].text).not.toContain("days left");
    const today = channelPostVariants("en", { title: "T", endsAt: now - 1000 }, "https://t.me/x", now);
    expect(today[2].text).toContain("ends today");
  });
});

describe("backend campaign statuses", () => {
  it("maps settled and voided", () => {
    expect(mapCampaignStatus("settled")).toBe("completed");
    expect(mapCampaignStatus("voided")).toBe("cancelled");
  });
});
