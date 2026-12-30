// Raffle Hub campaign money service: escrow lock, settlement, expiry,
// void and held-share release. All functions run inside the caller's
// transaction; ledger rows + state transitions commit or roll back
// together, and every money movement is exactly-once via the
// (user_id, type, reference_id=campaign_id) unique index (migration 0018)
// plus guarded status transitions.
//
// Design decision (plan.md data model): separate `campaigns` table +
// item created at escrow lock, NOT campaign fields on items. Pre-live
// campaigns (pending/awaiting escrow/rejected/expired) never pollute the
// items feed/draw machinery; at lock a normal item row is created with
// sponsor_id/campaign_id so tickets, commit-reveal draw, refund fan-out,
// watchlist and winners are reused unchanged. Economics snapshot lives
// on the campaign (locked at approval) and is copied onto the item.
import { loadTicketPrice } from "@/lib/ticketPrice";
import { sponsorAvatarPath } from "@/lib/channelMedia";
import { notificationText } from "@/lib/i18n";
import type postgres from "postgres";
import type { CampaignRow, ItemRow, PlatformSettingsRow, SponsorRow } from "@/lib/db/types";
import { campaignColumns, itemColumns, platformSettingsColumns } from "@/lib/db/columns";
import {
  quoteCampaign,
  settleCampaignMath,
  type CampaignQuote,
  type SponsorEconomicsSettings,
} from "@/lib/sponsor";
import { generateDrawSeed, sha256Hex } from "@/lib/draw/fairness";
import { enqueueNotification, enqueueNotifications } from "@/lib/outbox";
import { writeAdminAudit } from "@/lib/audit";
import { RouteError } from "@/lib/errors";
import { loadWithdrawableBalance } from "@/lib/withdrawable";

type Tx = postgres.TransactionSql;
type Sql = postgres.Sql | postgres.TransactionSql;

/** Sponsor economics from the settings row (margin fraction -> whole %). */
export function sponsorEconomicsFromSettings(
  row: Pick<
    PlatformSettingsRow,
    | "sponsor_margin_pct"
    | "sponsor_share_bps"
    | "sponsor_min_prize_usd"
    | "sponsor_max_prize_usd"
    | "sponsor_new_max_prize_usd"
    | "sponsor_new_weekly_cap"
    | "sponsor_weekly_cap"
    | "sponsor_min_duration_days"
    | "sponsor_max_duration_days"
    | "sponsor_escrow_expiry_hours"
    | "sponsor_listing_fee_usd"
  >,
): SponsorEconomicsSettings {
  return {
    marginPct: Math.round(Number(row.sponsor_margin_pct) * 100),
    shareBps: row.sponsor_share_bps,
    minPrizeUsd: Number(row.sponsor_min_prize_usd),
    maxPrizeUsd: Number(row.sponsor_max_prize_usd),
    newSponsorMaxPrizeUsd: Number(row.sponsor_new_max_prize_usd),
    newSponsorWeeklyCap: row.sponsor_new_weekly_cap,
    weeklyCap: row.sponsor_weekly_cap,
    minDurationDays: row.sponsor_min_duration_days,
    maxDurationDays: row.sponsor_max_duration_days,
    escrowExpiryHours: row.sponsor_escrow_expiry_hours,
    listingFeeUsd: Number(row.sponsor_listing_fee_usd),
  };
}

export async function loadSettings(tx: Sql): Promise<PlatformSettingsRow> {
  const [row] = await tx<PlatformSettingsRow[]>`
    select ${platformSettingsColumns(tx)} from platform_settings where id = true
  `;
  if (!row) throw new RouteError(500, "settings_not_seeded");
  // Quotes always use the fixed toman price, not the legacy USD setting.
  const price = await loadTicketPrice(tx);
  return { ...row, default_ticket_price_usd: price.usd.toFixed(2) };
}

/** Quote for a campaign row from its snapshot (post-approval) or live settings. */
export function quoteForCampaign(
  campaign: Pick<
    CampaignRow,
    "prize_value_usd" | "margin_pct" | "share_bps" | "ticket_price_usd" | "listing_fee_usd"
  >,
  economics: SponsorEconomicsSettings,
  defaultTicketPriceUsd: number,
): CampaignQuote {
  const snapshotEconomics: SponsorEconomicsSettings =
    campaign.margin_pct !== null && campaign.share_bps !== null
      ? {
          ...economics,
          marginPct: Math.round(Number(campaign.margin_pct) * 100),
          shareBps: campaign.share_bps,
          listingFeeUsd: Number(campaign.listing_fee_usd),
        }
      : economics;
  return quoteCampaign({
    prizeValueUsd: Number(campaign.prize_value_usd),
    ticketPriceUsd: campaign.ticket_price_usd
      ? Number(campaign.ticket_price_usd)
      : defaultTicketPriceUsd,
    economics: snapshotEconomics,
  });
}

export function toSponsorResponse(
  row: SponsorRow,
  stats?: { campaignsRun: number; prizesPaidUsd: number },
) {
  return {
    id: row.id,
    userId: row.user_id,
    channelId: row.channel_id,
    channelUsername: row.channel_username,
    channelTitle: row.channel_title,
    avatarUrl: row.avatar_file_id
      ? sponsorAvatarPath(row.channel_username)
      : (row.avatar_url ??
        (row.status === "verified" ? sponsorAvatarPath(row.channel_username) : null)),
    subscriberCount: row.subscriber_count ? Number(row.subscriber_count) : null,
    status: row.status,
    verifyMethod: row.verify_method,
    botVerified: row.bot_verified_at !== null,
    verifiedAt: row.verified_at ? new Date(row.verified_at).getTime() : null,
    reverifyRequired: row.reverify_required,
    firstSuccessfulDrawAt: row.first_successful_draw_at
      ? new Date(row.first_successful_draw_at).getTime()
      : null,
    reviewNote: row.review_note,
    banReason: row.ban_reason,
    campaignsRun: stats?.campaignsRun ?? 0,
    prizesPaidUsd: stats?.prizesPaidUsd ?? 0,
    createdAt: new Date(row.created_at).getTime(),
    updatedAt: new Date(row.updated_at).getTime(),
  };
}

export function toCampaignResponse(
  row: CampaignRow,
  quote: CampaignQuote | null,
  botUsername?: string,
) {
  return {
    id: row.id,
    sponsorId: row.sponsor_id,
    itemId: row.item_id,
    title: row.title,
    description: row.description,
    imageUrl: row.image_url,
    prizeValueUsd: Number(row.prize_value_usd),
    durationDays: row.duration_days,
    requestedStartsAt: row.requested_starts_at ? new Date(row.requested_starts_at).getTime() : null,
    category: row.category,
    tags: row.tags ?? [],
    status: row.status,
    escrowStatus: row.escrow_status,
    escrowAmountUsd: row.escrow_amount_usd ? Number(row.escrow_amount_usd) : null,
    escrowMethod: row.escrow_method,
    escrowReceiptReference: row.escrow_receipt_reference,
    escrowExpiresAt: row.escrow_expires_at ? new Date(row.escrow_expires_at).getTime() : null,
    escrowLockedAt: row.escrow_locked_at ? new Date(row.escrow_locked_at).getTime() : null,
    reviewNote: row.review_note,
    approvedAt: row.approved_at ? new Date(row.approved_at).getTime() : null,
    endRequestedAt: row.end_requested_at ? new Date(row.end_requested_at).getTime() : null,
    settlementStatus: row.settlement_status,
    revenueUsd: row.revenue_usd ? Number(row.revenue_usd) : null,
    reimbursementUsd: row.reimbursement_usd ? Number(row.reimbursement_usd) : null,
    sponsorShareUsd: row.sponsor_share_usd ? Number(row.sponsor_share_usd) : null,
    platformShareUsd: row.platform_share_usd ? Number(row.platform_share_usd) : null,
    winnerUserId: row.winner_user_id,
    settledAt: row.settled_at ? new Date(row.settled_at).getTime() : null,
    quote,
    shareLink:
      row.item_id && botUsername
        ? `https://t.me/${botUsername.replace(/^@/, "")}?startapp=campaign_${row.item_id}`
        : null,
    createdAt: new Date(row.created_at).getTime(),
    updatedAt: new Date(row.updated_at).getTime(),
  };
}

/** Public sponsor badge for item payloads (no private fields). */
export interface PublicSponsor {
  channelTitle: string | null;
  username: string;
  avatarUrl: string | null;
  subscriberCount: number | null;
  campaignsRun: number;
  prizesPaidUsd: number;
}

export async function loadSponsorStats(
  tx: Sql,
  sponsorId: string,
): Promise<{ campaignsRun: number; prizesPaidUsd: number }> {
  const [row] = await tx<{ campaigns_run: string; prizes_paid: string }[]>`
    select count(*) filter (where status = 'settled') as campaigns_run,
           coalesce(sum(prize_value_usd) filter (where status = 'settled'), 0) as prizes_paid
    from campaigns where sponsor_id = ${sponsorId}
  `;
  return {
    campaignsRun: Number(row?.campaigns_run ?? 0),
    prizesPaidUsd: Number(row?.prizes_paid ?? 0),
  };
}

/** loadSponsorStats for a whole page of sponsors in one grouped query. */
export async function loadSponsorStatsMany(
  tx: Sql,
  sponsorIds: string[],
): Promise<Map<string, { campaignsRun: number; prizesPaidUsd: number }>> {
  if (sponsorIds.length === 0) return new Map();
  const rows = await tx<{ sponsor_id: string; campaigns_run: string; prizes_paid: string }[]>`
    select sponsor_id, count(*) as campaigns_run,
           coalesce(sum(prize_value_usd), 0) as prizes_paid
    from campaigns where sponsor_id = any(${sponsorIds}::uuid[]) and status = 'settled'
    group by sponsor_id
  `;
  return new Map(
    rows.map((r) => [
      r.sponsor_id,
      { campaignsRun: Number(r.campaigns_run), prizesPaidUsd: Number(r.prizes_paid) },
    ]),
  );
}

/**
 * Lock escrow and go live: create the item, write ledger holds, flip the
 * campaign to live. Caller has already locked the sponsor user row (wallet
 * path) or verified the manual receipt (admin path) and locked the
 * campaign row; this re-checks state under those locks.
 *
 * Ledger: wallet path debits escrow_hold (-prize) [+ listing_fee (-fee)].
 * Manual path first credits topup_manual (+prize+fee, the external receipt
 * entering the ledger) then the same debits — net zero at lock, and the
 * later escrow_release on refund/cancel correctly returns external money
 * into the sponsor's withdrawable wallet.
 */
export async function lockEscrowAndGoLive(
  tx: Tx,
  input: {
    campaign: CampaignRow;
    sponsor: SponsorRow;
    method: "wallet" | "manual";
    receiptReference?: string | null;
    receiptUrl?: string | null;
    reviewedBy?: string | null;
  },
): Promise<{ campaign: CampaignRow; item: ItemRow }> {
  const { campaign, sponsor } = input;
  if (campaign.status !== "awaiting_escrow") {
    throw new RouteError(409, "invalid_campaign_status", undefined, { status: campaign.status });
  }
  if (campaign.escrow_status === "locked") throw new RouteError(409, "escrow_already_locked");
  if (
    campaign.ticket_count === null ||
    campaign.reroll_threshold === null ||
    campaign.ticket_price_usd === null ||
    campaign.margin_pct === null
  ) {
    throw new RouteError(409, "invalid_campaign_status", undefined, {
      message: "Campaign economics snapshot missing; approve the campaign first.",
    });
  }
  const prizeUsd = Number(campaign.prize_value_usd);
  const feeUsd = Number(campaign.listing_fee_usd);
  const dueUsd = Math.round((prizeUsd + feeUsd) * 100) / 100;

  if (input.method === "wallet") {
    // Spend-only bonus credit cannot fund a prize (it would pay out as cash).
    const available = Number(await loadWithdrawableBalance(tx, sponsor.user_id));
    if (available < dueUsd) {
      throw new RouteError(402, "insufficient_balance", undefined, {
        balanceUsd: available,
        escrowDueUsd: dueUsd,
      });
    }
  } else {
    await tx`
      insert into wallet_transactions (user_id, amount_usd, type, reference_id, metadata)
      values (${sponsor.user_id}, ${dueUsd}, 'topup_manual', ${campaign.id},
              ${tx.json({ escrowReceiptReference: input.receiptReference ?? null, campaignId: campaign.id })})
      on conflict (user_id, type, reference_id) where reference_id is not null
        and type in ('topup_crypto','topup_stars','topup_irr','topup_manual','refund','payout',
                     'referral_bonus','first_charge_bonus','withdrawal_hold','withdrawal_refund',
                     'escrow_hold','escrow_release','escrow_payout','sponsor_share','listing_fee')
      do nothing
    `;
  }
  await tx`
    insert into wallet_transactions (user_id, amount_usd, type, reference_id, metadata)
    values (${sponsor.user_id}, ${-prizeUsd}, 'escrow_hold', ${campaign.id},
            ${tx.json({ method: input.method, campaignId: campaign.id })})
    on conflict (user_id, type, reference_id) where reference_id is not null
      and type in ('topup_crypto','topup_stars','topup_irr','topup_manual','refund','payout',
                   'referral_bonus','first_charge_bonus','withdrawal_hold','withdrawal_refund',
                   'escrow_hold','escrow_release','escrow_payout','sponsor_share','listing_fee')
    do nothing
  `;
  if (feeUsd > 0) {
    await tx`
      insert into wallet_transactions (user_id, amount_usd, type, reference_id, metadata)
      values (${sponsor.user_id}, ${-feeUsd}, 'listing_fee', ${campaign.id},
              ${tx.json({ campaignId: campaign.id })})
      on conflict (user_id, type, reference_id) where reference_id is not null
        and type in ('topup_crypto','topup_stars','topup_irr','topup_manual','refund','payout',
                     'referral_bonus','first_charge_bonus','withdrawal_hold','withdrawal_refund',
                     'escrow_hold','escrow_release','escrow_payout','sponsor_share','listing_fee')
      do nothing
    `;
  }

  const startsAt =
    campaign.requested_starts_at && new Date(campaign.requested_starts_at).getTime() > Date.now()
      ? new Date(campaign.requested_starts_at)
      : null;
  const endsAt = new Date(
    (startsAt ? startsAt.getTime() : Date.now()) + campaign.duration_days * 24 * 60 * 60 * 1000,
  );
  const seed = generateDrawSeed();
  const seedHash = await sha256Hex(seed);
  const [item] = await tx<ItemRow[]>`
    insert into items (
      title, description, image_url, value_usd, ticket_price_usd, margin_pct,
      ticket_count, reroll_threshold, ends_at, draw_seed_hash, draw_seed_secret,
      category, tags, is_featured, featured_at, starts_at, sponsor_id, campaign_id,
      ticket_price_toman
    ) values (
      ${campaign.title}, ${campaign.description}, ${campaign.image_url},
      ${prizeUsd}, ${Number(campaign.ticket_price_usd)}, ${Number(campaign.margin_pct)},
      ${campaign.ticket_count}, ${campaign.reroll_threshold}, ${endsAt}, ${seedHash}, ${seed},
      ${campaign.category}, ${campaign.tags}::text[], false, null, ${startsAt},
      ${sponsor.id}, ${campaign.id},
      (select ticket_price_toman from campaigns where id = ${campaign.id})
    )
    returning ${itemColumns(tx)}
  `;
  if (!item) throw new RouteError(500, "item_not_created");
  const [updated] = await tx<CampaignRow[]>`
    update campaigns
    set status = 'live', item_id = ${item.id}, escrow_status = 'locked',
        escrow_amount_usd = ${dueUsd}, escrow_method = ${input.method},
        escrow_receipt_reference = coalesce(${input.receiptReference ?? null}, escrow_receipt_reference),
        escrow_receipt_url = coalesce(${input.receiptUrl ?? null}, escrow_receipt_url),
        escrow_reviewed_by = ${input.reviewedBy ?? null},
        escrow_reviewed_at = case when ${input.reviewedBy ?? null}::uuid is null then escrow_reviewed_at else now() end,
        escrow_locked_at = now(), updated_at = now()
    where id = ${campaign.id} and status = 'awaiting_escrow'
    returning ${campaignColumns(tx)}
  `;
  if (!updated) throw new RouteError(409, "invalid_campaign_status");
  await enqueueNotification(tx, {
    userId: sponsor.user_id,
    type: "campaign_live",
    text: notificationText("campaign_live", { title: campaign.title, escrowUsd: dueUsd }),
    metadata: { campaignId: campaign.id, itemId: item.id },
  });
  return { campaign: updated, item };
}

/**
 * Release escrow back to the sponsor wallet exactly once (cancel pre-live,
 * refund path). Listing fee is kept by the platform. Returns true when
 * this call performed the release.
 */
export async function releaseEscrow(
  tx: Tx,
  campaign: CampaignRow,
  sponsorUserId: string,
  reason: string,
): Promise<boolean> {
  const prizeUsd = Number(campaign.prize_value_usd);
  const inserted = await tx`
    insert into wallet_transactions (user_id, amount_usd, type, reference_id, metadata)
    values (${sponsorUserId}, ${prizeUsd}, 'escrow_release', ${campaign.id},
            ${tx.json({ reason, campaignId: campaign.id })})
    on conflict (user_id, type, reference_id) where reference_id is not null
      and type in ('topup_crypto','topup_stars','topup_irr','topup_manual','refund','payout',
                   'referral_bonus','first_charge_bonus','withdrawal_hold','withdrawal_refund',
                   'escrow_hold','escrow_release','escrow_payout','sponsor_share','listing_fee')
    do nothing
  `;
  return inserted.count > 0;
}

/**
 * Settle a sponsored item inside the draw/refund transaction (consumer).
 * Draw: winner already credited escrow_payout by the consumer; here the
 * sponsor is reimbursed min(revenue, prize) as escrow_release and credited
 * sponsor_share (floor cent), platform keeps the remainder. Refund:
 * buyers already refunded by the consumer; escrow released in full.
 * Banned sponsor/user: sponsor credits are HELD (settlement_status='held',
 * amounts recorded, no ledger rows) pending admin release-share; the
 * winner/buyers are never affected. Exactly-once: guarded live->terminal
 * transition; a replay finds no live campaign and no-ops.
 */
export async function settleCampaignForItem(
  tx: Tx,
  item: ItemRow,
  outcome: "draw" | "refund",
  winnerUserId: string | null,
): Promise<void> {
  if (!item.campaign_id) return;
  const [campaign] = await tx<CampaignRow[]>`
    select ${campaignColumns(tx)} from campaigns where id = ${item.campaign_id} for update
  `;
  if (!campaign || campaign.status !== "live") return;
  const [sponsor] = await tx<SponsorRow[]>`
    select id, user_id, channel_id, channel_username, channel_title, avatar_url, avatar_file_id,
           subscriber_count, status, verify_method, verification_code,
           verification_code_expires_at, bot_verified_at, verified_at,
           reverify_required, first_successful_draw_at, reviewed_by, reviewed_at,
           review_note, banned_at, ban_reason, created_at, updated_at
    from sponsors where id = ${campaign.sponsor_id} for update
  `;
  if (!sponsor) return;
  const [sponsorUser] = await tx<{ banned_at: Date | null }[]>`
    select banned_at from users where telegram_id = ${sponsor.user_id}
  `;
  const held = sponsor.status === "banned" || sponsorUser?.banned_at != null;
  const prizeUsd = Number(campaign.prize_value_usd);
  const revenueUsd = Math.round(item.tickets_sold * Number(item.ticket_price_usd) * 100) / 100;

  if (outcome === "refund") {
    const [updated] = await tx<CampaignRow[]>`
      update campaigns
      set status = 'refunded', escrow_status = ${held ? "held" : "released"},
          settlement_status = ${held ? "held" : "settled"},
          revenue_usd = ${revenueUsd}, reimbursement_usd = ${prizeUsd},
          sponsor_share_usd = 0, platform_share_usd = 0,
          share_held_reason = ${held ? "sponsor_banned" : null},
          settled_at = now(), updated_at = now()
      where id = ${campaign.id} and status = 'live'
      returning ${campaignColumns(tx)}
    `;
    if (!updated) return;
    if (!held) await releaseEscrow(tx, campaign, sponsor.user_id, "refund_threshold_missed");
    await enqueueNotification(tx, {
      userId: sponsor.user_id,
      type: held ? "campaign_share_held" : "campaign_refunded",
      text: held
        ? notificationText("campaign_share_held_refund", { title: campaign.title })
        : notificationText("campaign_refunded", { title: campaign.title, prizeUsd }),
      metadata: { campaignId: campaign.id, itemId: item.id },
    });
    return;
  }

  const math = settleCampaignMath({
    prizeValueUsd: prizeUsd,
    revenueUsd,
    shareBps: campaign.share_bps ?? 5000,
    listingFeeUsd: Number(campaign.listing_fee_usd),
  });
  const [updated] = await tx<CampaignRow[]>`
    update campaigns
    set status = 'settled', escrow_status = ${held ? "held" : "paid_out"},
        settlement_status = ${held ? "held" : "settled"},
        revenue_usd = ${revenueUsd}, reimbursement_usd = ${math.reimbursementUsd},
        sponsor_share_usd = ${math.sponsorShareUsd},
        platform_share_usd = ${math.platformShareUsd},
        winner_user_id = ${winnerUserId},
        share_held_reason = ${held ? "sponsor_banned" : null},
        settled_at = now(), updated_at = now()
    where id = ${campaign.id} and status = 'live'
    returning ${campaignColumns(tx)}
  `;
  if (!updated) return;
  await tx`
    update sponsors
    set first_successful_draw_at = coalesce(first_successful_draw_at, now()), updated_at = now()
    where id = ${sponsor.id}
  `;
  if (!held) await creditSponsorSettlement(tx, updated, sponsor.user_id);
  await enqueueNotification(tx, {
    userId: sponsor.user_id,
    type: held ? "campaign_share_held" : "campaign_settled",
    text: held
      ? notificationText("campaign_share_held_settled", { title: campaign.title })
      : notificationText("campaign_settled", {
          title: campaign.title,
          reimbursementUsd: math.reimbursementUsd,
          sponsorShareUsd: math.sponsorShareUsd,
        }),
    metadata: { campaignId: campaign.id, itemId: item.id },
  });
}

/** Credit recorded reimbursement + share exactly once (settlement/release). */
export async function creditSponsorSettlement(
  tx: Tx,
  campaign: CampaignRow,
  sponsorUserId: string,
): Promise<void> {
  const reimbursement = Number(campaign.reimbursement_usd ?? 0);
  const share = Number(campaign.sponsor_share_usd ?? 0);
  if (reimbursement > 0) {
    await tx`
      insert into wallet_transactions (user_id, amount_usd, type, reference_id, metadata)
      values (${sponsorUserId}, ${reimbursement}, 'escrow_release', ${campaign.id},
              ${tx.json({ reason: "settlement_reimbursement", campaignId: campaign.id })})
      on conflict (user_id, type, reference_id) where reference_id is not null
        and type in ('topup_crypto','topup_stars','topup_irr','topup_manual','refund','payout',
                     'referral_bonus','first_charge_bonus','withdrawal_hold','withdrawal_refund',
                     'escrow_hold','escrow_release','escrow_payout','sponsor_share','listing_fee')
      do nothing
    `;
  }
  if (share > 0) {
    await tx`
      insert into wallet_transactions (user_id, amount_usd, type, reference_id, metadata)
      values (${sponsorUserId}, ${share}, 'sponsor_share', ${campaign.id},
              ${tx.json({ campaignId: campaign.id, revenueUsd: Number(campaign.revenue_usd ?? 0) })})
      on conflict (user_id, type, reference_id) where reference_id is not null
        and type in ('topup_crypto','topup_stars','topup_irr','topup_manual','refund','payout',
                     'referral_bonus','first_charge_bonus','withdrawal_hold','withdrawal_refund',
                     'escrow_hold','escrow_release','escrow_payout','sponsor_share','listing_fee')
      do nothing
    `;
  }
}

/**
 * Escrow expiry sweep (scenario 3): awaiting_escrow past its deadline with
 * no receipt under review -> expired, slot freed, no money moved. A manual
 * receipt already submitted (escrow_status='pending_review') never expires
 * under the sponsor — admin delay is not sponsor fault.
 */
export const ESCROW_EXPIRY_BATCH = 100;

export async function expireStaleEscrowCampaigns(tx: Tx): Promise<number> {
  // Bounded batch + SKIP LOCKED: a campaign whose row is locked by a
  // concurrent escrow-confirm/cancel is left for the next reconciler tick
  // instead of blocking (or deadlocking against) the whole sweep. The
  // status/escrow predicates are re-checked in the UPDATE, so a campaign
  // that went live or got a receipt under review in the meantime is
  // never expired. Idempotent: expired rows no longer match.
  const expired = await tx<{ id: string; title: string; user_id: string }[]>`
    update campaigns c
    set status = 'expired', escrow_status = 'expired', updated_at = now()
    from sponsors s
    where s.id = c.sponsor_id
      and c.id in (
        select id from campaigns
        where status = 'awaiting_escrow'
          and escrow_status = 'awaiting'
          and escrow_expires_at is not null and escrow_expires_at <= now()
        order by escrow_expires_at asc, id asc
        limit ${ESCROW_EXPIRY_BATCH}
        for update skip locked
      )
      and c.status = 'awaiting_escrow'
      and c.escrow_status = 'awaiting'
    returning c.id, c.title, s.user_id
  `;
  await enqueueNotifications(
    tx,
    expired.map((row) => ({
      userId: row.user_id,
      type: "campaign_escrow_expired",
      text: notificationText("campaign_escrow_expired", { title: row.title }),
      metadata: { campaignId: row.id },
    })),
  );
  return expired.length;
}

/** Admin release of held sponsor credits (scenario 13/15/24 disposition). */
export async function releaseHeldSettlement(
  tx: Tx,
  campaignId: string,
  adminId: string,
): Promise<CampaignRow> {
  const [campaign] = await tx<CampaignRow[]>`
    select ${campaignColumns(tx)} from campaigns where id = ${campaignId} for update
  `;
  if (!campaign) throw new RouteError(404, "campaign_not_found");
  if (campaign.settlement_status !== "held") {
    throw new RouteError(409, "settlement_not_held", undefined, {
      settlementStatus: campaign.settlement_status,
    });
  }
  const [sponsor] = await tx<{ user_id: string }[]>`
    select user_id from sponsors where id = ${campaign.sponsor_id}
  `;
  if (!sponsor) throw new RouteError(404, "sponsor_not_found");
  await creditSponsorSettlement(tx, campaign, sponsor.user_id);
  const [updated] = await tx<CampaignRow[]>`
    update campaigns
    set settlement_status = 'released',
        escrow_status = ${campaign.status === "refunded" || campaign.status === "voided" ? "released" : "paid_out"},
        share_released_at = now(), share_released_by = ${adminId}, updated_at = now()
    where id = ${campaign.id} and settlement_status = 'held'
    returning ${campaignColumns(tx)}
  `;
  if (!updated) throw new RouteError(409, "settlement_not_held");
  await writeAdminAudit(tx, {
    adminId,
    action: "campaign.release_share",
    entityType: "campaign",
    entityId: campaign.id,
    metadata: {
      reimbursementUsd: Number(campaign.reimbursement_usd ?? 0),
      sponsorShareUsd: Number(campaign.sponsor_share_usd ?? 0),
    },
  });
  await enqueueNotification(tx, {
    userId: sponsor.user_id,
    type: "campaign_share_released",
    text: notificationText("campaign_share_released", { title: campaign.title }),
    metadata: { campaignId: campaign.id },
  });
  return updated;
}
