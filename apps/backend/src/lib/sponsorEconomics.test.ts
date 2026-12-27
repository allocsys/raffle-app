import { describe, expect, it } from "vitest";
import { parseSponsorEconomicsUpdate } from "@/api/routes/adminSettings";
import {
  quoteForCampaign,
  sponsorEconomicsFromSettings,
  toCampaignResponse,
  toSponsorResponse,
} from "@/lib/campaigns";
import { DEFAULT_SPONSOR_ECONOMICS } from "@/lib/sponsor";
import type { CampaignRow, SponsorRow } from "@/lib/db/types";

describe("sponsor economics settings parse", () => {
  it("accepts partial valid updates", () => {
    const parsed = parseSponsorEconomicsUpdate({ marginPct: 25 }, DEFAULT_SPONSOR_ECONOMICS);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.marginPct).toBe(25);
      expect(parsed.value.shareBps).toBe(5000);
      expect(parsed.changedFields).toEqual(["marginPct"]);
    }
  });
  it("rejects unknown fields, fractional margin, inverted bounds", () => {
    expect(parseSponsorEconomicsUpdate({ nope: 1 }, DEFAULT_SPONSOR_ECONOMICS).ok).toBe(false);
    expect(parseSponsorEconomicsUpdate({ marginPct: 30.5 }, DEFAULT_SPONSOR_ECONOMICS).ok).toBe(
      false,
    );
    expect(parseSponsorEconomicsUpdate({ minPrizeUsd: 2000 }, DEFAULT_SPONSOR_ECONOMICS).ok).toBe(
      false,
    );
    expect(parseSponsorEconomicsUpdate({ shareBps: 10001 }, DEFAULT_SPONSOR_ECONOMICS).ok).toBe(
      false,
    );
    expect(
      parseSponsorEconomicsUpdate({ listingFeeUsd: 1.005 }, DEFAULT_SPONSOR_ECONOMICS).ok,
    ).toBe(false);
    expect(parseSponsorEconomicsUpdate({ weeklyCap: 1 }, DEFAULT_SPONSOR_ECONOMICS).ok).toBe(false);
  });
  it("maps settings row fractions to percent economics", () => {
    const economics = sponsorEconomicsFromSettings({
      sponsor_margin_pct: "0.30",
      sponsor_share_bps: 5000,
      sponsor_min_prize_usd: "10",
      sponsor_max_prize_usd: "1000",
      sponsor_new_max_prize_usd: "200",
      sponsor_new_weekly_cap: 2,
      sponsor_weekly_cap: 5,
      sponsor_min_duration_days: 1,
      sponsor_max_duration_days: 14,
      sponsor_escrow_expiry_hours: 72,
      sponsor_listing_fee_usd: "0",
    } as never);
    expect(economics).toEqual(DEFAULT_SPONSOR_ECONOMICS);
  });
});

describe("campaign response shaping", () => {
  const campaign = {
    id: "c1",
    sponsor_id: "s1",
    item_id: null,
    prize_value_usd: "100",
    title: "Prize",
    description: null,
    image_url: null,
    duration_days: 7,
    requested_starts_at: null,
    category: null,
    tags: [],
    status: "pending_review",
    margin_pct: null,
    share_bps: null,
    ticket_price_usd: null,
    ticket_count: null,
    threshold_ticket_count: null,
    listing_fee_usd: null,
    escrow_status: "none",
    escrow_method: null,
    escrow_receipt_reference: null,
    escrow_receipt_url: null,
    escrow_expires_at: null,
    escrow_locked_at: null,
    review_note: null,
    reviewed_at: null,
    approved_at: null,
    end_requested_at: null,
    cancel_reason: null,
    settlement_status: "none",
    revenue_usd: null,
    reimbursement_usd: null,
    sponsor_share_usd: null,
    platform_share_usd: null,
    winner_user_id: null,
    settled_at: null,
    created_at: new Date(),
    updated_at: new Date(),
  } as unknown as CampaignRow;

  it("quotes $100 prize as 130 tickets, threshold 100", () => {
    const quote = quoteForCampaign(campaign, DEFAULT_SPONSOR_ECONOMICS, 1);
    expect(quote.ticketCount).toBe(130);
    expect(quote.thresholdTicketCount).toBe(100);
    expect(quote.escrowDueUsd).toBe(100);
    const response = toCampaignResponse(campaign, quote, "MadRafflebot");
    expect(response.status).toBe("pending_review");
    expect(response.quote?.ticketCount).toBe(130);
  });

  it("shapes sponsor without private fields", () => {
    const sponsor = {
      id: "s1",
      user_id: 42,
      channel_id: null,
      channel_username: "chan",
      channel_title: "Chan",
      avatar_url: null,
      avatar_file_id: null,
      subscriber_count: 10,
      status: "verified",
      verify_method: "manual",
      verification_code: "RAFFLE-ABC123",
      verification_code_expires_at: null,
      bot_verified_at: null,
      verified_at: new Date(),
      reverify_required: false,
      first_successful_draw_at: null,
      review_note: null,
      reviewed_at: null,
      banned_at: null,
      ban_reason: null,
      created_at: new Date(),
      updated_at: new Date(),
    } as unknown as SponsorRow;
    const response = toSponsorResponse(sponsor, { campaignsRun: 2, prizesPaidUsd: 150 });
    expect(response.channelUsername).toBe("chan");
    expect(response.campaignsRun).toBe(2);
    expect(JSON.stringify(response)).not.toContain("RAFFLE-ABC123");
  });
});
