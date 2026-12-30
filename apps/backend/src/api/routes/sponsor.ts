// Raffle Hub sponsor surface (P1+P4): apply/verify, campaign request,
// escrow funding, dashboard. Manual review of sponsors AND campaigns in
// v1 — bot verification only stamps proof for the admin queue, it never
// auto-approves. Economics/caps are settings-driven; the snapshot locks
// at campaign approval (see lib/campaigns.ts).
import { notificationText } from "@/lib/i18n";
import { requestChannelMove } from "@/lib/sponsorClaim";
import { Hono } from "hono";
import type { AppEnv } from "@/lib/appEnv";
import { db } from "@/lib/db/client";
import type { CampaignRow, ItemRow, SponsorRow } from "@/lib/db/types";
import { campaignColumns, itemColumns, sponsorColumns } from "@/lib/db/columns";
import { requireAuth } from "@/api/middleware/auth";
import { rateLimit } from "@/api/middleware/rateLimit";
import { campaignWriteLimiter, sponsorApplyLimiter } from "@/lib/auth/rateLimit";
import { boundedString, isHttpsUrl, isUuid } from "@/lib/http";
import { parseSchemaBody, type Schema } from "@/lib/schema";
import { RouteError, routeErrorResponse } from "@/lib/errors";
import {
  generateVerificationCode,
  parseChannelInput,
  quoteCampaign,
  sponsorCaps,
  validateCampaignInput,
} from "@/lib/sponsor";
import {
  loadSettings,
  loadSponsorStats,
  lockEscrowAndGoLive,
  quoteForCampaign,
  releaseEscrow,
  sponsorEconomicsFromSettings,
  toCampaignResponse,
  toSponsorResponse,
} from "@/lib/campaigns";
import { sponsorVerificationApiEnabled, verifyChannelAdmin } from "@/lib/sponsorVerify";
import { dispatchOutboxSoon, enqueueNotification, enqueueOutbox } from "@/lib/outbox";
import {
  botAdminVerified,
  enqueueChannelPostEvent,
  loadChannelPostOptIn,
  recordChannelPostOptIn,
} from "../../queues/channelPosts";
import { CAMPAIGN_TEMPLATES, buildAnalytics, buildShareKit } from "./sponsorPolish";
import { cursorTimestamp, isCursorTimestamp, pageResult, parsePageParams } from "@/lib/pagination";

export const sponsorRoute = new Hono<AppEnv>();

const CAMPAIGN_SCHEMA: Schema = {
  title: { type: "string", error: "invalid_title" },
  description: { type: "string", nullable: true, error: "invalid_description" },
  imageUrl: { type: "string", nullable: true, error: "invalid_image_url" },
  prizeValueUsd: { type: "number", error: "invalid_prize_value" },
  durationDays: { type: "integer", error: "invalid_duration" },
  startsAt: { type: "string", nullable: true, error: "invalid_starts_at" },
  category: { type: "string", nullable: true, error: "invalid_category" },
  tags: { type: "array", nullable: true, error: "invalid_tags" },
};

async function loadOwnSponsor(
  sql: ReturnType<typeof db>,
  userId: number,
): Promise<SponsorRow | null> {
  const [row] = await sql<SponsorRow[]>`
    select ${sponsorColumns(sql)} from sponsors where user_id = ${userId}
  `;
  return row ?? null;
}

async function assertNotBanned(sql: ReturnType<typeof db>, userId: number): Promise<void> {
  const [user] = await sql<{ banned_at: Date | null }[]>`
    select banned_at from users where telegram_id = ${userId}
  `;
  if (user?.banned_at) throw new RouteError(403, "account_suspended");
}

function assertSponsorCanCampaign(sponsor: SponsorRow | null): SponsorRow {
  if (!sponsor) throw new RouteError(404, "sponsor_not_found");
  if (sponsor.status === "banned") throw new RouteError(403, "sponsor_banned");
  if (sponsor.status !== "verified") throw new RouteError(403, "sponsor_not_verified");
  if (sponsor.reverify_required) throw new RouteError(409, "sponsor_reverify_required");
  return sponsor;
}

/**
 * POST /api/sponsor/apply { channel: "@name" | "https://t.me/name" }
 * Requires proof of ownership: the bot and the applicant must both be
 * channel admins, otherwise 403 channel_proof_required and nothing is
 * stored. Then creates/refreshes the pending application (the one-time
 * code is still issued, for re-verification). Approval is always manual.
 * -> { sponsor, verification: { code, codeExpiresAt, botVerified,
 *      botCheckReason, instructions } }
 */
sponsorRoute.post(
  "/apply",
  requireAuth("write"),
  rateLimit({ scope: "sponsor-apply", limiter: sponsorApplyLimiter, key: "userIp" }),
  async (c) => {
    const parsed = await parseSchemaBody(c.req, {
      channel: { type: "string", error: "invalid_channel" },
      channelUsername: { type: "string", error: "invalid_channel" },
    });
    if (!parsed.ok) return c.json({ error: parsed.error, field: parsed.field }, 400);
    const channel = parseChannelInput(parsed.body.channel ?? parsed.body.channelUsername);
    if (!channel) return c.json({ error: "invalid_channel" }, 400);
    const userId = c.var.telegramUser.id;
    const sql = db(c);
    try {
      await assertNotBanned(sql, userId);
      const existing = await loadOwnSponsor(sql, userId);
      if (existing?.status === "banned") throw new RouteError(403, "sponsor_banned");
      if (
        existing &&
        existing.status === "verified" &&
        existing.channel_username.toLowerCase() !== channel.username.toLowerCase()
      ) {
        // One channel per sponsor in v1 (multi-channel is a later phase).
        throw new RouteError(409, "sponsor_already_applied", undefined, {
          message: "This account already sponsors a different channel.",
        });
      }
      // A channel is only claimed by someone who proved they run it: an
      // unproven pending application must not lock out the real owner.
      // SPONSOR_VERIFICATION_API=off (tests/local) keeps the code-only path.
      const proofRequired = sponsorVerificationApiEnabled(c.env);
      const [claimed] = await sql<{ user_id: string }[]>`
        select user_id from sponsors
        where lower(channel_username) = lower(${channel.username})
          and user_id <> ${userId}
          and (
            status in ('verified', 'banned')
            or (status = 'pending' and (bot_verified_at is not null or ${!proofRequired}))
          )
      `;
      if (claimed) throw new RouteError(409, "channel_already_claimed");

      // Best-effort bot-admin proof (fail-closed to manual review + code).
      let botVerified = false;
      let botCheckReason: string | null = "verification_api_disabled";
      let channelId: number | null = null;
      let channelTitle: string | null = null;
      let subscriberCount: number | null = null;
      let avatarFileId: string | null = null;
      if (proofRequired) {
        const result = await verifyChannelAdmin({
          botToken: c.env.BOT_TOKEN,
          channelUsername: channel.username,
          requesterTelegramId: userId,
        });
        botVerified = result.botVerified;
        botCheckReason = result.reason;
        channelId = result.channelId;
        channelTitle = result.channelTitle;
        subscriberCount = result.subscriberCount;
        avatarFileId = result.avatarFileId;
      }
      if (proofRequired && !botVerified) {
        const bot = (c.env.BOT_USERNAME ?? "SpinLetbot").replace(/^@/, "");
        throw new RouteError(403, "channel_proof_required", undefined, {
          reason: botCheckReason,
          message: `Add @${bot} as an admin of your channel, then apply again. You must be an admin of the channel yourself.`,
        });
      }
      const code = generateVerificationCode();
      const codeExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
      const sponsor = await sql.begin(async (tx) => {
        if (proofRequired) {
          // Free the unique channel claim held by older unproven applications.
          await tx`
            update sponsors
            set status = 'rejected', review_note = 'channel_ownership_not_proven', updated_at = now()
            where lower(channel_username) = lower(${channel.username})
              and user_id <> ${userId} and status = 'pending' and bot_verified_at is null
          `;
        }
        const [row] = await tx<SponsorRow[]>`
          insert into sponsors (
            user_id, channel_id, channel_username, channel_title, subscriber_count,
            avatar_file_id,
            status, verify_method, verification_code, verification_code_expires_at,
            bot_verified_at
          ) values (
            ${userId}, ${channelId}, ${channel.username}, ${channelTitle}, ${subscriberCount},
            ${avatarFileId},
            'pending', ${botVerified ? "bot_admin" : null}, ${code}, ${codeExpiresAt},
            ${botVerified ? new Date() : null}
          )
          on conflict (user_id) do update set
            channel_id = coalesce(excluded.channel_id, sponsors.channel_id),
            channel_username = excluded.channel_username,
            channel_title = coalesce(excluded.channel_title, sponsors.channel_title),
            subscriber_count = coalesce(excluded.subscriber_count, sponsors.subscriber_count),
            avatar_file_id = coalesce(excluded.avatar_file_id, sponsors.avatar_file_id),
            status = case when sponsors.status = 'verified' then 'verified' else 'pending' end,
            verify_method = coalesce(excluded.verify_method, sponsors.verify_method),
            verification_code = excluded.verification_code,
            verification_code_expires_at = excluded.verification_code_expires_at,
            bot_verified_at = coalesce(excluded.bot_verified_at, sponsors.bot_verified_at),
            review_note = case when sponsors.status = 'rejected' then null else sponsors.review_note end,
            updated_at = now()
          returning ${sponsorColumns(tx)}
        `;
        return row ?? null;
      });
      if (!sponsor) return c.json({ error: "internal_error" }, 500);
      const stats = await loadSponsorStats(sql, sponsor.id);
      return c.json(
        {
          sponsor: toSponsorResponse(sponsor, stats),
          verification: {
            code,
            codeExpiresAt: codeExpiresAt.getTime(),
            botVerified,
            botCheckReason,
            instructions: botVerified
              ? "Channel admin confirmed via bot. Your application is in manual review."
              : `Add @${(c.env.BOT_USERNAME ?? "SpinLetbot").replace(/^@/, "")} as a channel admin, or post the code ${code} in your channel within 24 hours. Then wait for manual review.`,
          },
        },
        existing ? 200 : 201,
      );
    } catch (err) {
      if (err instanceof RouteError) return routeErrorResponse(c, err);
      // Partial unique channel claim raced another applicant.
      if ((err as { code?: string }).code === "23505") {
        return c.json({ error: "channel_already_claimed" }, 409);
      }
      throw err;
    }
  },
);

/**
 * POST /api/sponsor/claim-channel { channel }
 * For someone who applied with the wrong Telegram account: the channel
 * OWNER asks to move the sponsor profile here. The account holding it must
 * Approve in the bot; see lib/sponsorClaim.ts. -> 202 { pending, expiresAt }
 */
sponsorRoute.post(
  "/claim-channel",
  requireAuth("write"),
  rateLimit({ scope: "sponsor-claim", limiter: sponsorApplyLimiter, key: "userIp" }),
  async (c) => {
    const parsed = await parseSchemaBody(c.req, {
      channel: { type: "string", error: "invalid_channel" },
    });
    if (!parsed.ok) return c.json({ error: parsed.error, field: parsed.field }, 400);
    const channel = parseChannelInput(parsed.body.channel);
    if (!channel) return c.json({ error: "invalid_channel" }, 400);
    const userId = c.var.telegramUser.id;
    const sql = db(c);
    try {
      await assertNotBanned(sql, userId);
      const { expiresAt } = await requestChannelMove(sql, c.env, {
        channel: channel.username,
        toUserId: userId,
        toUsername: c.var.telegramUser.username,
      });
      dispatchOutboxSoon(sql, c.env);
      return c.json({ pending: true, expiresAt: expiresAt.getTime() }, 202);
    } catch (err) {
      if (err instanceof RouteError) return routeErrorResponse(c, err);
      throw err;
    }
  },
);

/** Sales/earnings figures shown per campaign (list and /stats). */
function campaignStats(
  campaign: CampaignRow,
  item: ItemRow | null,
  quote: ReturnType<typeof quoteForCampaign>,
  economics: ReturnType<typeof sponsorEconomicsFromSettings>,
) {
  const ticketsSold = item?.tickets_sold ?? 0;
  const terminal = ["settled", "refunded", "voided"].includes(campaign.status);
  const revenueUsd =
    terminal && campaign.revenue_usd !== null
      ? Number(campaign.revenue_usd)
      : Math.round(ticketsSold * Number(item?.ticket_price_usd ?? quote!.ticketPriceUsd) * 100) /
        100;
  return {
    ticketsSold,
    ticketsTotal: item?.ticket_count ?? quote!.ticketCount,
    thresholdTicketCount: item?.reroll_threshold ?? quote!.thresholdTicketCount,
    revenueUsd,
    // Terminal campaigns report the recorded settlement, never a
    // projection (refunded/voided revenue was returned to buyers).
    projectedReimbursementUsd:
      terminal && campaign.reimbursement_usd !== null
        ? Number(campaign.reimbursement_usd)
        : Math.min(revenueUsd, Number(campaign.prize_value_usd)),
    projectedSponsorShareUsd:
      terminal && campaign.sponsor_share_usd !== null
        ? Number(campaign.sponsor_share_usd)
        : Math.floor(
            Math.max(0, revenueUsd - Number(campaign.prize_value_usd)) *
              ((campaign.share_bps ?? economics.shareBps) / 100),
          ) / 100,
    endsAt: item ? new Date(item.ends_at).getTime() : null,
    itemStatus: item?.status ?? null,
    isPaused: item?.is_paused ?? false,
  };
}

/** GET /api/sponsor/me -> { sponsor | null, economics, caps } */
sponsorRoute.get("/me", requireAuth("read"), async (c) => {
  const sql = db(c);
  const [sponsor, settings] = await Promise.all([
    loadOwnSponsor(sql, c.var.telegramUser.id),
    loadSettings(sql),
  ]);
  const economics = sponsorEconomicsFromSettings(settings);
  const caps = sponsorCaps(economics, sponsor?.first_successful_draw_at != null);
  const stats = sponsor ? await loadSponsorStats(sql, sponsor.id) : undefined;
  return c.json({
    sponsor: sponsor ? toSponsorResponse(sponsor, stats) : null,
    economics: { ...economics, ticketPriceUsd: Number(settings.default_ticket_price_usd) },
    caps,
  });
});

/**
 * POST /api/sponsor/campaigns { title, description?,
 *   prizeValueUsd, durationDays, startsAt?, category?, tags? }
 * -> { campaign (with quote) } status pending_review.
 * Weekly cap counts approved/live campaigns only (scenario 2) and is
 * enforced at approval; the prize cap is enforced here and at approval.
 */
sponsorRoute.post(
  "/campaigns",
  requireAuth("write"),
  rateLimit({ scope: "campaign-write", limiter: campaignWriteLimiter, key: "userIp" }),
  async (c) => {
    const parsed = await parseSchemaBody(c.req, CAMPAIGN_SCHEMA);
    if (!parsed.ok) return c.json({ error: parsed.error, field: parsed.field }, 400);
    const sql = db(c);
    try {
      await assertNotBanned(sql, c.var.telegramUser.id);
      const sponsor = assertSponsorCanCampaign(await loadOwnSponsor(sql, c.var.telegramUser.id));
      const settings = await loadSettings(sql);
      const economics = sponsorEconomicsFromSettings(settings);
      const validated = validateCampaignInput(parsed.body, economics, {
        hasSuccessfulDraw: sponsor.first_successful_draw_at != null,
      });
      if (!validated.ok) {
        return c.json({ error: validated.error, field: validated.field }, 400);
      }
      const v = validated.value;
      const quote = quoteCampaign({
        prizeValueUsd: v.prizeValueUsd,
        ticketPriceUsd: Number(settings.default_ticket_price_usd),
        economics,
      });
      const [campaign] = await sql<CampaignRow[]>`
        insert into campaigns (
          sponsor_id, title, description, image_url, prize_value_usd,
          duration_days, requested_starts_at, category, tags, listing_fee_usd
        ) values (
          ${sponsor.id}, ${v.title}, ${v.description}, ${v.imageUrl},
          ${v.prizeValueUsd}, ${v.durationDays}, ${v.startsAt}, ${v.category},
          ${v.tags}::text[], ${economics.listingFeeUsd}
        )
        returning ${campaignColumns(sql)}
      `;
      if (!campaign) return c.json({ error: "internal_error" }, 500);
      return c.json({ campaign: toCampaignResponse(campaign, quote, c.env.BOT_USERNAME) }, 201);
    } catch (err) {
      if (err instanceof RouteError) return routeErrorResponse(c, err);
      throw err;
    }
  },
);

/** GET /api/sponsor/campaigns?limit=&cursor= -> { campaigns, nextCursor } */
sponsorRoute.get("/campaigns", requireAuth("read"), async (c) => {
  const page = parsePageParams((k) => c.req.query(k), 20, 100);
  if (!page) return c.json({ error: "invalid_pagination" }, 400);
  const k = page.cursor;
  if (k && !(k.length === 2 && isCursorTimestamp(k[0]) && isUuid(k[1] as string))) {
    return c.json({ error: "invalid_cursor" }, 400);
  }
  const sql = db(c);
  const [sponsor, settings] = await Promise.all([
    loadOwnSponsor(sql, c.var.telegramUser.id),
    loadSettings(sql),
  ]);
  if (!sponsor) return c.json({ campaigns: [], nextCursor: null });
  const economics = sponsorEconomicsFromSettings(settings);
  const rows = await sql<(CampaignRow & { cursor_ts: string })[]>`
    select ${campaignColumns(sql)},
           to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_ts
    from campaigns where sponsor_id = ${sponsor.id}
      ${k ? sql`and (created_at, id) < (${k[0] as string}::timestamptz, ${k[1] as string}::uuid)` : sql``}
    order by created_at desc, id desc limit ${page.limit + 1}
  `;
  const { page: pageRows, nextCursor } = pageResult(rows, page.limit, (r) => [
    cursorTimestamp(r, r.created_at),
    r.id,
  ]);
  // Stats ship with the list, so the hub needs no per-campaign request.
  const itemIds = pageRows.flatMap((r) => (r.item_id ? [r.item_id] : []));
  const items = itemIds.length
    ? await sql<ItemRow[]>`
        select ${itemColumns(sql)} from items where id = any(${itemIds}::uuid[])
      `
    : [];
  const itemById = new Map(items.map((i) => [i.id, i]));
  return c.json({
    campaigns: pageRows.map((r) => {
      const quote = quoteForCampaign(r, economics, Number(settings.default_ticket_price_usd));
      const item = r.item_id ? (itemById.get(r.item_id) ?? null) : null;
      return {
        ...toCampaignResponse(r, quote, c.env.BOT_USERNAME),
        stats: campaignStats(r, item, quote, economics),
      };
    }),
    nextCursor,
  });
});

async function loadOwnCampaign(
  sql: ReturnType<typeof db>,
  userId: number,
  campaignId: string,
): Promise<{ sponsor: SponsorRow; campaign: CampaignRow } | null> {
  const sponsor = await loadOwnSponsor(sql, userId);
  if (!sponsor) return null;
  const [campaign] = await sql<CampaignRow[]>`
    select ${campaignColumns(sql)} from campaigns
    where id = ${campaignId} and sponsor_id = ${sponsor.id}
  `;
  return campaign ? { sponsor, campaign } : null;
}

/**
 * PATCH /api/sponsor/campaigns/:id — edit while pending_review only.
 * After approval economics/prize are locked (scenario 26): change means
 * admin reject + new request. -> { campaign }
 */
sponsorRoute.patch(
  "/campaigns/:id",
  requireAuth("write"),
  rateLimit({ scope: "campaign-write", limiter: campaignWriteLimiter, key: "userIp" }),
  async (c) => {
    const id = c.req.param("id");
    if (!isUuid(id)) return c.json({ error: "invalid_id" }, 400);
    const parsed = await parseSchemaBody(c.req, CAMPAIGN_SCHEMA);
    if (!parsed.ok) return c.json({ error: parsed.error, field: parsed.field }, 400);
    const sql = db(c);
    try {
      const own = await loadOwnCampaign(sql, c.var.telegramUser.id, id);
      if (!own) throw new RouteError(404, "campaign_not_found");
      if (own.campaign.status !== "pending_review") {
        throw new RouteError(409, "campaign_locked", undefined, {
          status: own.campaign.status,
        });
      }
      const settings = await loadSettings(sql);
      const economics = sponsorEconomicsFromSettings(settings);
      const validated = validateCampaignInput(parsed.body, economics, {
        hasSuccessfulDraw: own.sponsor.first_successful_draw_at != null,
      });
      if (!validated.ok) return c.json({ error: validated.error, field: validated.field }, 400);
      const v = validated.value;
      const [campaign] = await sql<CampaignRow[]>`
        update campaigns set title = ${v.title}, description = ${v.description},
          image_url = ${v.imageUrl}, prize_value_usd = ${v.prizeValueUsd},
          duration_days = ${v.durationDays}, requested_starts_at = ${v.startsAt},
          category = ${v.category}, tags = ${v.tags}::text[],
          listing_fee_usd = ${economics.listingFeeUsd}, updated_at = now()
        where id = ${id} and status = 'pending_review'
        returning ${campaignColumns(sql)}
      `;
      if (!campaign) throw new RouteError(409, "campaign_locked");
      return c.json({
        campaign: toCampaignResponse(
          campaign,
          quoteCampaign({
            prizeValueUsd: v.prizeValueUsd,
            ticketPriceUsd: Number(settings.default_ticket_price_usd),
            economics,
          }),
          c.env.BOT_USERNAME,
        ),
      });
    } catch (err) {
      if (err instanceof RouteError) return routeErrorResponse(c, err);
      throw err;
    }
  },
);

/**
 * POST /api/sponsor/campaigns/:id/resubmit — rejected/cancelled/expired
 * campaign cloned into a fresh pending_review request (scenario 2).
 */
sponsorRoute.post(
  "/campaigns/:id/resubmit",
  requireAuth("write"),
  rateLimit({ scope: "campaign-write", limiter: campaignWriteLimiter, key: "userIp" }),
  async (c) => {
    const id = c.req.param("id");
    if (!isUuid(id)) return c.json({ error: "invalid_id" }, 400);
    const parsed = await parseSchemaBody(c.req, {}, { allowEmpty: true });
    if (!parsed.ok) return c.json({ error: parsed.error, field: parsed.field }, 400);
    const sql = db(c);
    try {
      await assertNotBanned(sql, c.var.telegramUser.id);
      const own = await loadOwnCampaign(sql, c.var.telegramUser.id, id);
      if (!own) throw new RouteError(404, "campaign_not_found");
      assertSponsorCanCampaign(own.sponsor);
      if (!["rejected", "cancelled", "expired"].includes(own.campaign.status)) {
        throw new RouteError(409, "invalid_campaign_status", undefined, {
          status: own.campaign.status,
        });
      }
      const settings = await loadSettings(sql);
      const economics = sponsorEconomicsFromSettings(settings);
      const validated = validateCampaignInput(
        {
          title: own.campaign.title,
          description: own.campaign.description,
          imageUrl: own.campaign.image_url,
          prizeValueUsd: Number(own.campaign.prize_value_usd),
          durationDays: own.campaign.duration_days,
          category: own.campaign.category,
          tags: own.campaign.tags,
        },
        economics,
        { hasSuccessfulDraw: own.sponsor.first_successful_draw_at != null },
      );
      if (!validated.ok) return c.json({ error: validated.error, field: validated.field }, 400);
      const v = validated.value;
      const [campaign] = await sql<CampaignRow[]>`
        insert into campaigns (
          sponsor_id, title, description, image_url, prize_value_usd,
          duration_days, category, tags, listing_fee_usd
        ) values (
          ${own.sponsor.id}, ${v.title}, ${v.description}, ${v.imageUrl},
          ${v.prizeValueUsd}, ${v.durationDays}, ${v.category},
          ${v.tags}::text[], ${economics.listingFeeUsd}
        )
        returning ${campaignColumns(sql)}
      `;
      if (!campaign) return c.json({ error: "internal_error" }, 500);
      return c.json(
        {
          campaign: toCampaignResponse(
            campaign,
            quoteCampaign({
              prizeValueUsd: v.prizeValueUsd,
              ticketPriceUsd: Number(settings.default_ticket_price_usd),
              economics,
            }),
            c.env.BOT_USERNAME,
          ),
        },
        201,
      );
    } catch (err) {
      if (err instanceof RouteError) return routeErrorResponse(c, err);
      throw err;
    }
  },
);

/**
 * POST /api/sponsor/campaigns/:id/escrow
 *   { method: "wallet" }                                  -> lock + live now
 *   { method: "manual", receiptReference, receiptUrl? }   -> pending admin review
 * Wallet path debits escrow_hold under the user row lock (insufficient
 * balance blocks, no partial escrow — scenario 5). Duplicate manual
 * receipt references are blocked like top-ups (scenario 4).
 */
sponsorRoute.post(
  "/campaigns/:id/escrow",
  requireAuth("write"),
  rateLimit({ scope: "campaign-write", limiter: campaignWriteLimiter, key: "userIp" }),
  async (c) => {
    const id = c.req.param("id");
    if (!isUuid(id)) return c.json({ error: "invalid_id" }, 400);
    const parsed = await parseSchemaBody(c.req, {
      method: { type: "string", error: "invalid_method" },
      receiptReference: { type: "string", nullable: true, error: "escrow_receipt_required" },
      reference: { type: "string", nullable: true, error: "escrow_receipt_required" },
      receiptUrl: { type: "string", nullable: true, error: "invalid_receipt_url" },
    });
    if (!parsed.ok) return c.json({ error: parsed.error, field: parsed.field }, 400);
    const method = parsed.body.method;
    if (method !== "wallet" && method !== "manual") {
      return c.json({ error: "invalid_method" }, 400);
    }
    const receiptReference = boundedString(
      parsed.body.receiptReference ?? parsed.body.reference,
      200,
    );
    const receiptUrl =
      typeof parsed.body.receiptUrl === "string" && parsed.body.receiptUrl.trim()
        ? parsed.body.receiptUrl.trim()
        : null;
    if (method === "manual" && !receiptReference) {
      return c.json({ error: "escrow_receipt_required" }, 400);
    }
    if (receiptUrl && !isHttpsUrl(receiptUrl)) {
      return c.json({ error: "invalid_receipt_url" }, 400);
    }
    const sql = db(c);
    const userId = c.var.telegramUser.id;
    try {
      const result = await sql.begin(async (tx) => {
        // Lock order: user row first, then campaign (money invariant).
        const [user] = await tx<{ banned_at: Date | null }[]>`
          select banned_at from users where telegram_id = ${userId} for update
        `;
        if (user?.banned_at) throw new RouteError(403, "account_suspended");
        const [sponsor] = await tx<SponsorRow[]>`
          select ${sponsorColumns(tx)} from sponsors where user_id = ${userId}
        `;
        assertSponsorCanCampaign(sponsor ?? null);
        const [campaign] = await tx<CampaignRow[]>`
          select ${campaignColumns(tx)} from campaigns
          where id = ${id} and sponsor_id = ${sponsor?.id ?? null} for update
        `;
        if (!campaign || !sponsor) throw new RouteError(404, "campaign_not_found");
        if (campaign.status !== "awaiting_escrow") {
          throw new RouteError(409, "escrow_not_awaiting", undefined, {
            status: campaign.status,
          });
        }
        if (campaign.escrow_status === "locked") {
          throw new RouteError(409, "escrow_already_locked");
        }
        // A submitted receipt blocks both methods, so escrow is never paid twice.
        if (campaign.escrow_status === "pending_review") {
          throw new RouteError(409, "escrow_not_awaiting", undefined, {
            message: "A receipt is already under review for this campaign.",
          });
        }
        if (method === "manual") {
          // One receipt pays for one thing: wallet top-up or escrow, never both.
          await tx`select pg_advisory_xact_lock(hashtext(${receiptReference}))`;
          const [topup] = await tx`
            select 1 from wallet_topup_requests
            where method = 'manual' and reference_note = ${receiptReference}
              and status in ('pending', 'confirmed')
          `;
          if (topup) throw new RouteError(409, "duplicate_receipt_reference");
          const [dup] = await tx<{ id: string }[]>`
            select id from campaigns
            where escrow_receipt_reference = ${receiptReference}
              and escrow_status in ('pending_review','locked','paid_out','released','held')
              and id <> ${id}
          `;
          if (dup) throw new RouteError(409, "duplicate_receipt_reference");
          const [updated] = await tx<CampaignRow[]>`
            update campaigns set escrow_status = 'pending_review', escrow_method = 'manual',
              escrow_receipt_reference = ${receiptReference},
              escrow_receipt_url = ${receiptUrl}, escrow_submitted_at = now(),
              escrow_review_note = null, updated_at = now()
            where id = ${id} and status = 'awaiting_escrow'
            returning ${campaignColumns(tx)}
          `;
          if (!updated) throw new RouteError(409, "escrow_not_awaiting");
          return { campaign: updated, item: null as ItemRow | null };
        }
        const locked = await lockEscrowAndGoLive(tx, { campaign, sponsor, method: "wallet" });
        // E7 live post (opt-in + bot-admin guarded, deduped, savepointed:
        // never rolls back escrow). Reconciler scan is the backstop.
        await enqueueChannelPostEvent(
          tx,
          { campaignId: id, event: "live", botUsername: c.env.BOT_USERNAME },
          (t, notificationId) => enqueueOutbox(t, { type: "send_notification", notificationId }),
        );
        return locked;
      });
      dispatchOutboxSoon(sql, c.env);
      const settings = await loadSettings(sql);
      const economics = sponsorEconomicsFromSettings(settings);
      return c.json({
        campaign: toCampaignResponse(
          result.campaign,
          quoteForCampaign(result.campaign, economics, Number(settings.default_ticket_price_usd)),
          c.env.BOT_USERNAME,
        ),
        itemId: result.item?.id ?? result.campaign.item_id,
      });
    } catch (err) {
      if (err instanceof RouteError) return routeErrorResponse(c, err);
      if ((err as { code?: string }).code === "23505") {
        return c.json({ error: "duplicate_receipt_reference" }, 409);
      }
      throw err;
    }
  },
);

/**
 * POST /api/sponsor/campaigns/:id/cancel — pre-live only (scenario 6):
 * pending_review/awaiting_escrow free; escrow locked but item not yet
 * started with zero sales releases escrow in full. Live campaigns cannot
 * be cancelled unilaterally (scenario 11) — use request-end.
 */
sponsorRoute.post(
  "/campaigns/:id/cancel",
  requireAuth("write"),
  rateLimit({ scope: "campaign-write", limiter: campaignWriteLimiter, key: "userIp" }),
  async (c) => {
    const id = c.req.param("id");
    if (!isUuid(id)) return c.json({ error: "invalid_id" }, 400);
    const parsed = await parseSchemaBody(c.req, {}, { allowEmpty: true });
    if (!parsed.ok) return c.json({ error: parsed.error, field: parsed.field }, 400);
    const sql = db(c);
    const userId = c.var.telegramUser.id;
    try {
      const campaign = await sql.begin(async (tx) => {
        const [sponsor] = await tx<SponsorRow[]>`
          select ${sponsorColumns(tx)} from sponsors where user_id = ${userId}
        `;
        if (!sponsor) throw new RouteError(404, "campaign_not_found");
        // Lock order item -> campaign (draw consumer locks item first).
        const [peek] = await tx<{ item_id: string | null }[]>`
          select item_id from campaigns where id = ${id} and sponsor_id = ${sponsor.id}
        `;
        const [lockedItem] = peek?.item_id
          ? await tx<ItemRow[]>`
              select ${itemColumns(tx)} from items where id = ${peek.item_id} for update
            `
          : [undefined];
        const [row] = await tx<CampaignRow[]>`
          select ${campaignColumns(tx)} from campaigns
          where id = ${id} and sponsor_id = ${sponsor.id} for update
        `;
        if (!row) throw new RouteError(404, "campaign_not_found");
        if (row.status === "cancelled") return row; // idempotent
        // Money may already have been sent; an admin must resolve the receipt first.
        if (row.escrow_status === "pending_review") {
          throw new RouteError(409, "invalid_campaign_status", undefined, { status: row.status });
        }
        if (row.status === "pending_review" || row.status === "awaiting_escrow") {
          const [updated] = await tx<CampaignRow[]>`
            update campaigns set status = 'cancelled', cancelled_at = now(),
              escrow_status = case when escrow_status = 'pending_review' then 'none' else escrow_status end,
              escrow_receipt_reference = null, updated_at = now()
            where id = ${id} returning ${campaignColumns(tx)}
          `;
          return updated ?? row;
        }
        if (row.status === "live" && row.item_id) {
          const item = lockedItem;
          const notStarted = item?.starts_at && new Date(item.starts_at).getTime() > Date.now();
          if (item && notStarted && item.tickets_sold === 0 && item.status === "open") {
            await tx`update items set status = 'refunded', is_paused = true where id = ${item.id}`;
            await releaseEscrow(tx, row, sponsor.user_id, "cancel_pre_live");
            const [updated] = await tx<CampaignRow[]>`
              update campaigns set status = 'cancelled', cancelled_at = now(),
                escrow_status = 'released', updated_at = now()
              where id = ${id} returning ${campaignColumns(tx)}
            `;
            await enqueueNotification(tx, {
              userId: sponsor.user_id,
              type: "campaign_cancelled",
              text: notificationText("campaign_cancelled", { title: row.title }),
              metadata: { campaignId: id },
            });
            return updated ?? row;
          }
        }
        throw new RouteError(409, "invalid_campaign_status", undefined, {
          status: row.status,
          message: "Live campaigns cannot be cancelled; request an admin end instead.",
        });
      });
      dispatchOutboxSoon(sql, c.env);
      const settings = await loadSettings(sql);
      return c.json({
        campaign: toCampaignResponse(
          campaign,
          quoteForCampaign(
            campaign,
            sponsorEconomicsFromSettings(settings),
            Number(settings.default_ticket_price_usd),
          ),
          c.env.BOT_USERNAME,
        ),
      });
    } catch (err) {
      if (err instanceof RouteError) return routeErrorResponse(c, err);
      throw err;
    }
  },
);

/**
 * POST /api/sponsor/campaigns/:id/request-end — sponsor asks admin to end
 * a live campaign (scenario 11); admin executes draw-or-refund.
 */
sponsorRoute.post(
  "/campaigns/:id/request-end",
  requireAuth("write"),
  rateLimit({ scope: "campaign-write", limiter: campaignWriteLimiter, key: "userIp" }),
  async (c) => {
    const id = c.req.param("id");
    if (!isUuid(id)) return c.json({ error: "invalid_id" }, 400);
    const parsed = await parseSchemaBody(c.req, {}, { allowEmpty: true });
    if (!parsed.ok) return c.json({ error: parsed.error, field: parsed.field }, 400);
    const sql = db(c);
    try {
      const own = await loadOwnCampaign(sql, c.var.telegramUser.id, id);
      if (!own) throw new RouteError(404, "campaign_not_found");
      if (own.campaign.status !== "live") {
        throw new RouteError(409, "invalid_campaign_status", undefined, {
          status: own.campaign.status,
        });
      }
      const [campaign] = await sql<CampaignRow[]>`
        update campaigns set end_requested_at = coalesce(end_requested_at, now()),
          updated_at = now()
        where id = ${id} returning ${campaignColumns(sql)}
      `;
      if (!campaign) throw new RouteError(404, "campaign_not_found");
      const settings = await loadSettings(sql);
      return c.json({
        campaign: toCampaignResponse(
          campaign,
          quoteForCampaign(
            campaign,
            sponsorEconomicsFromSettings(settings),
            Number(settings.default_ticket_price_usd),
          ),
          c.env.BOT_USERNAME,
        ),
      });
    } catch (err) {
      if (err instanceof RouteError) return routeErrorResponse(c, err);
      throw err;
    }
  },
);

/**
 * GET /api/sponsor/campaigns/:id/stats — sales, projected settlement,
 * share link + ready-to-post channel text (P4 post helper).
 */
sponsorRoute.get("/campaigns/:id/stats", requireAuth("read"), async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "invalid_id" }, 400);
  const sql = db(c);
  const own = await loadOwnCampaign(sql, c.var.telegramUser.id, id);
  if (!own) return c.json({ error: "campaign_not_found" }, 404);
  const { sponsor, campaign } = own;
  const settings = await loadSettings(sql);
  const economics = sponsorEconomicsFromSettings(settings);
  const quote = quoteForCampaign(campaign, economics, Number(settings.default_ticket_price_usd));
  let item: ItemRow | null = null;
  if (campaign.item_id) {
    const [row] = await sql<ItemRow[]>`
      select ${itemColumns(sql)} from items where id = ${campaign.item_id}
    `;
    item = row ?? null;
  }
  const shareLink =
    campaign.item_id && c.env.BOT_USERNAME
      ? `https://t.me/${c.env.BOT_USERNAME.replace(/^@/, "")}?startapp=campaign_${campaign.item_id}`
      : null;
  return c.json({
    campaign: toCampaignResponse(campaign, quote, c.env.BOT_USERNAME),
    stats: campaignStats(campaign, item, quote, economics),
    shareLink,
    suggestedPostText: shareLink
      ? `🎟️ ${campaign.title} — win $${Number(campaign.prize_value_usd).toFixed(2)}! Prize escrowed and guaranteed. Enter here: ${shareLink}`
      : null,
    channelUsername: sponsor.channel_username,
  });
});

// ---- E4 sponsor polish + E7 channel-post opt-in ----
// Own-sponsor scoping via loadOwnCampaign: others' campaigns 404, no leak.
/** GET /api/sponsor/campaign-templates — presets only; creating from one
 *  still goes through POST /campaigns validation/caps/review/escrow. */
sponsorRoute.get("/campaign-templates", requireAuth("read"), async (c) =>
  c.json({ templates: CAMPAIGN_TEMPLATES }),
);

async function loadOwnItem(sql: ReturnType<typeof db>, campaign: CampaignRow) {
  if (!campaign.item_id) return null;
  const [row] = await sql<ItemRow[]>`
    select ${itemColumns(sql)} from items where id = ${campaign.item_id}`;
  return row ?? null;
}

/** GET /api/sponsor/campaigns/:id/analytics — read-only sales analytics;
 *  projected earnings hidden until the campaign is approved. */
sponsorRoute.get("/campaigns/:id/analytics", requireAuth("read"), async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "invalid_id" }, 400);
  const sql = db(c);
  const own = await loadOwnCampaign(sql, c.var.telegramUser.id, id);
  if (!own) return c.json({ error: "campaign_not_found" }, 404);
  const { campaign } = own;
  const settings = await loadSettings(sql);
  const economics = sponsorEconomicsFromSettings(settings);
  const quote = quoteForCampaign(campaign, economics, Number(settings.default_ticket_price_usd));
  const item = await loadOwnItem(sql, campaign);
  const stats = campaignStats(campaign, item, quote, economics);
  const [viewRow] = campaign.item_id
    ? await sql<{ view_count: string }[]>`
        select view_count from items where id = ${campaign.item_id}`
    : [];
  const ticketsPerDay = campaign.item_id
    ? await sql<{ date: string; tickets: number }[]>`
        select to_char(created_at at time zone 'UTC', 'YYYY-MM-DD') as date,
               count(*)::int as tickets
        from tickets where item_id = ${campaign.item_id}
        group by 1 order by 1`
    : [];
  return c.json({
    campaignId: id,
    status: campaign.status,
    ...buildAnalytics({
      campaignStatus: campaign.status,
      views: Number(viewRow?.view_count ?? 0),
      ticketsSold: stats.ticketsSold,
      ticketsPerDay,
      revenueUsd: stats.revenueUsd,
      thresholdTicketCount: stats.thresholdTicketCount,
      ticketPriceUsd: Number(item?.ticket_price_usd ?? quote!.ticketPriceUsd),
      projectedReimbursementUsd: stats.projectedReimbursementUsd,
      projectedSponsorShareUsd: stats.projectedSponsorShareUsd,
    }),
  });
});

/** GET /api/sponsor/campaigns/:id/share-kit — manual sharing only (no
 *  auto-posting); live campaigns only. */
sponsorRoute.get("/campaigns/:id/share-kit", requireAuth("read"), async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "invalid_id" }, 400);
  const sql = db(c);
  const own = await loadOwnCampaign(sql, c.var.telegramUser.id, id);
  if (!own) return c.json({ error: "campaign_not_found" }, 404);
  const { sponsor, campaign } = own;
  if (campaign.status !== "live" || !campaign.item_id) {
    return c.json({ error: "campaign_not_live", status: campaign.status }, 409);
  }
  const item = await loadOwnItem(sql, campaign);
  return c.json({
    campaignId: id,
    ...buildShareKit({
      itemId: campaign.item_id,
      botUsername: c.env.BOT_USERNAME,
      title: campaign.title,
      prizeValueUsd: Number(campaign.prize_value_usd),
      ticketPriceUsd: item ? Number(item.ticket_price_usd) : null,
      endsAt: item?.ends_at ?? null,
      channelName: sponsor.channel_username ? `@${sponsor.channel_username}` : null,
    }),
  });
});

function channelPostStateResponse(
  campaignId: string,
  sponsor: SponsorRow,
  state: { optIn: boolean; language: string },
) {
  return {
    campaignId,
    optIn: state.optIn,
    language: state.language,
    botAdminVerified: botAdminVerified({
      status: sponsor.status,
      reverifyRequired: sponsor.reverify_required,
      botVerifiedAt: sponsor.bot_verified_at,
      channelId: sponsor.channel_id,
    }),
    channelUsername: sponsor.channel_username,
  };
}

/** GET /api/sponsor/campaigns/:id/channel-posts — opt-in state (default off). */
sponsorRoute.get("/campaigns/:id/channel-posts", requireAuth("read"), async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "invalid_id" }, 400);
  const sql = db(c);
  const own = await loadOwnCampaign(sql, c.var.telegramUser.id, id);
  if (!own) return c.json({ error: "campaign_not_found" }, 404);
  const state = await sql.begin((tx) => loadChannelPostOptIn(tx, id));
  return c.json(channelPostStateResponse(id, own.sponsor, state));
});

/** PUT /api/sponsor/campaigns/:id/channel-posts { optIn, language? }.
 *  Stored even if the bot is not (yet) channel admin; the posting guard
 *  still requires bot-admin verified, reported as botAdminVerified. */
sponsorRoute.put(
  "/campaigns/:id/channel-posts",
  requireAuth("write"),
  rateLimit({ scope: "campaign-write", limiter: campaignWriteLimiter, key: "userIp" }),
  async (c) => {
    const id = c.req.param("id");
    if (!isUuid(id)) return c.json({ error: "invalid_id" }, 400);
    const parsed = await parseSchemaBody(c.req, {
      optIn: { type: "boolean", error: "invalid_opt_in" },
      language: { type: "string", nullable: true, error: "invalid_language" },
    });
    if (!parsed.ok) return c.json({ error: parsed.error, field: parsed.field }, 400);
    const { optIn, language } = parsed.body;
    if (typeof optIn !== "boolean") return c.json({ error: "invalid_opt_in" }, 400);
    if (language != null && language !== "en" && language !== "fa") {
      return c.json({ error: "invalid_language" }, 400);
    }
    const sql = db(c);
    const own = await loadOwnCampaign(sql, c.var.telegramUser.id, id);
    if (!own) return c.json({ error: "campaign_not_found" }, 404);
    const state = await sql.begin(async (tx) => {
      const current = await loadChannelPostOptIn(tx, id);
      const next = { optIn, language: (language ?? current.language) as "en" | "fa" };
      await recordChannelPostOptIn(tx, {
        sponsorUserId: own.sponsor.user_id,
        campaignId: id,
        sponsorId: own.sponsor.id,
        ...next,
      });
      return next;
    });
    return c.json(channelPostStateResponse(id, own.sponsor, state));
  },
);
