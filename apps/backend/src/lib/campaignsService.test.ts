import { describe, expect, it } from "vitest";
import {
  creditSponsorSettlement,
  expireStaleEscrowCampaigns,
  loadSettings,
  loadSponsorStats,
  lockEscrowAndGoLive,
  releaseEscrow,
  releaseHeldSettlement,
  settleCampaignForItem,
} from "@/lib/campaigns";
import type { CampaignRow, ItemRow, SponsorRow } from "@/lib/db/types";

// Fake postgres.js tagged-template: handler decides rows by query text.
// Covers service branches DB-free; real SQL is covered by the PG17
// integration suite.
function fakeTx(handler: (query: string) => unknown[]) {
  const queries: string[] = [];
  const tx = ((strings: unknown, ..._values: unknown[]) => {
    if (typeof strings === "string") return { fragment: strings };
    const query = (strings as string[]).join(" ? ");
    queries.push(query);
    const rows = handler(query) as unknown[] & { count: number };
    rows.count = rows.length;
    return Promise.resolve(rows);
  }) as never as Record<string, unknown> & ((...a: unknown[]) => unknown);
  (tx as Record<string, unknown>).json = (v: unknown) => v;
  return { tx: tx as never, queries };
}

const campaign = {
  id: "c1",
  sponsor_id: "s1",
  item_id: "i1",
  prize_value_usd: "100",
  title: "Prize",
  description: null,
  image_url: null,
  duration_days: 7,
  requested_starts_at: null,
  category: null,
  tags: [],
  status: "awaiting_escrow",
  margin_pct: "0.30",
  share_bps: 5000,
  ticket_price_usd: "1",
  ticket_count: 130,
  reroll_threshold: 100,
  listing_fee_usd: "0",
  escrow_status: "awaiting",
  reimbursement_usd: "100",
  sponsor_share_usd: "15",
  revenue_usd: "130",
  settlement_status: "held",
  created_at: new Date(),
  updated_at: new Date(),
} as unknown as CampaignRow;
const sponsor = {
  id: "s1",
  user_id: "42",
  status: "verified",
  channel_username: "chan",
} as unknown as SponsorRow;
const item = {
  id: "i1",
  campaign_id: "c1",
  tickets_sold: 130,
  ticket_price_usd: "1",
} as unknown as ItemRow;

describe("campaigns service (fake tx)", () => {
  it("loadSettings/stats", async () => {
    const { tx } = fakeTx((q) =>
      q.includes("campaigns_run")
        ? [{ campaigns_run: "2", prizes_paid: "150" }]
        : [{ id: true, ticket_price_toman: 100000, usd_to_toman_rate: "100000" }],
    );
    expect(await loadSettings(tx)).toMatchObject({ default_ticket_price_usd: "1.00" });
    expect(await loadSponsorStats(tx, "s1")).toEqual({ campaignsRun: 2, prizesPaidUsd: 150 });
  });

  it("lock wallet escrow goes live; insufficient blocks; invalid status blocks", async () => {
    const live = { ...campaign, status: "live" };
    const { tx } = fakeTx((q) => {
      if (q.includes("sum(amount_usd)")) return [{ balance: "500" }];
      if (q.includes("insert into items")) return [{ id: "i1" }];
      if (q.includes("update campaigns")) return [live];
      return [];
    });
    const result = await lockEscrowAndGoLive(tx, { campaign, sponsor, method: "wallet" });
    expect(result.campaign.status).toBe("live");

    const poor = fakeTx((q) => (q.includes("sum(amount_usd)") ? [{ balance: "10" }] : []));
    await expect(
      lockEscrowAndGoLive(poor.tx, { campaign, sponsor, method: "wallet" }),
    ).rejects.toMatchObject({ code: "insufficient_balance" });

    await expect(
      lockEscrowAndGoLive(tx, {
        campaign: { ...campaign, status: "live" } as CampaignRow,
        sponsor,
        method: "wallet",
      }),
    ).rejects.toMatchObject({ code: "invalid_campaign_status" });
    await expect(
      lockEscrowAndGoLive(tx, {
        campaign: { ...campaign, escrow_status: "locked" } as CampaignRow,
        sponsor,
        method: "manual",
      }),
    ).rejects.toMatchObject({ code: "escrow_already_locked" });
  });

  it("lock manual escrow with fee", async () => {
    const withFee = { ...campaign, listing_fee_usd: "2" } as CampaignRow;
    const { tx, queries } = fakeTx((q) => {
      if (q.includes("insert into items")) return [{ id: "i1" }];
      if (q.includes("update campaigns")) return [{ ...withFee, status: "live" }];
      return [];
    });
    await lockEscrowAndGoLive(tx, {
      campaign: withFee,
      sponsor,
      method: "manual",
      receiptReference: "r1",
      reviewedBy: "admin1",
    });
    expect(queries.some((q) => q.includes("topup_manual"))).toBe(true);
    expect(queries.some((q) => q.includes("listing_fee"))).toBe(true);
  });

  it("releaseEscrow + creditSponsorSettlement insert ledger rows", async () => {
    const { tx, queries } = fakeTx(() => [{ id: "x" }]);
    expect(await releaseEscrow(tx, campaign, "42", "cancel")).toBe(true);
    await creditSponsorSettlement(tx, campaign, "42");
    expect(queries.filter((q) => q.includes("wallet_transactions")).length).toBe(3);
    const none = fakeTx(() => []);
    expect(await releaseEscrow(none.tx, campaign, "42", "cancel")).toBe(false);
    await creditSponsorSettlement(
      none.tx,
      { ...campaign, reimbursement_usd: "0", sponsor_share_usd: "0" } as CampaignRow,
      "42",
    );
  });

  it("settle draw credits sponsor; refund releases; banned holds; replay no-ops", async () => {
    const liveCampaign = { ...campaign, status: "live" } as CampaignRow;
    const settled = { ...liveCampaign, status: "settled" } as CampaignRow;
    const make = (sponsorStatus: string) =>
      fakeTx((q) => {
        if (q.includes("from campaigns where")) return [liveCampaign];
        if (q.includes("from sponsors where")) return [{ ...sponsor, status: sponsorStatus }];
        if (q.includes("from users where")) return [{ banned_at: null }];
        if (q.includes("update campaigns")) return [settled];
        return [];
      });
    const draw = make("verified");
    await settleCampaignForItem(draw.tx, item, "draw", "99");
    expect(draw.queries.some((q) => q.includes("sponsor_share"))).toBe(true);

    const refund = make("verified");
    await settleCampaignForItem(refund.tx, item, "refund", null);
    expect(refund.queries.some((q) => q.includes("escrow_release"))).toBe(true);

    const banned = make("banned");
    await settleCampaignForItem(banned.tx, item, "draw", "99");
    expect(banned.queries.some((q) => q.includes("insert into wallet_transactions"))).toBe(false);

    const noop = fakeTx(() => []);
    await settleCampaignForItem(noop.tx, { ...item, campaign_id: null } as ItemRow, "draw", null);
    await settleCampaignForItem(noop.tx, item, "draw", null);
  });

  it("expire sweep notifies; releaseHeld credits + audits; not-held blocks", async () => {
    const exp = fakeTx((q) =>
      q.includes("status = 'expired'") ? [{ id: "c1", title: "Prize", user_id: "42" }] : [],
    );
    expect(await expireStaleEscrowCampaigns(exp.tx)).toBe(1);

    const held = { ...campaign, status: "settled", settlement_status: "held" } as CampaignRow;
    const rel = fakeTx((q) => {
      if (q.includes("from campaigns where")) return [held];
      if (q.includes("select user_id from sponsors")) return [{ user_id: "42" }];
      if (q.includes("update campaigns")) return [{ ...held, settlement_status: "released" }];
      return [];
    });
    const updated = await releaseHeldSettlement(rel.tx, "c1", "admin1");
    expect(updated.settlement_status).toBe("released");

    const notHeld = fakeTx((q) =>
      q.includes("from campaigns where") ? [{ ...held, settlement_status: "settled" }] : [],
    );
    await expect(releaseHeldSettlement(notHeld.tx, "c1", "admin1")).rejects.toMatchObject({
      code: "settlement_not_held",
    });
    const missing = fakeTx(() => []);
    await expect(releaseHeldSettlement(missing.tx, "nope", "admin1")).rejects.toMatchObject({
      code: "campaign_not_found",
    });
  });
});
