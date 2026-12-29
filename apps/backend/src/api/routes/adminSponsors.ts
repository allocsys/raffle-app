// Raffle Hub admin surface (P1): sponsor/campaign review queues, escrow
// receipt review, ban/void/release-share, sponsor economics settings.
// Every mutation is audit-logged in the same transaction and notifies the
// sponsor via the outbox. Mounted at /api/admin/{sponsors,campaigns} and
// /admin/{sponsors,campaigns} (same handlers, see src/index.ts).
import { notificationText, refundNotificationText } from "@/lib/i18n";
import { Hono } from "hono";
import type { AppEnv } from "@/lib/appEnv";
import { db } from "@/lib/db/client";
import type { CampaignRow, ItemRow, SponsorRow } from "@/lib/db/types";
import { campaignColumns, itemColumns, sponsorColumns } from "@/lib/db/columns";
import { requireAdminAuth } from "@/api/middleware/adminAuth";
import { boundedString, isUuid } from "@/lib/http";
import { parseSchemaBody, type Schema } from "@/lib/schema";
import { RouteError, routeErrorResponse } from "@/lib/errors";
import { writeAdminAudit } from "@/lib/audit";
import { dispatchOutboxSoon, enqueueNotification, enqueueOutbox } from "@/lib/outbox";
import { quoteCampaign, sponsorCaps } from "@/lib/sponsor";
import { displayImageUrl, refreshChannelProfile } from "@/lib/channelMedia";
import { sponsorVerificationApiEnabled } from "@/lib/sponsorVerify";
import {
  loadSettings,
  loadSponsorStats,
  loadSponsorStatsMany,
  lockEscrowAndGoLive,
  quoteForCampaign,
  releaseHeldSettlement,
  sponsorEconomicsFromSettings,
  toCampaignResponse,
  toSponsorResponse,
} from "@/lib/campaigns";
import { fanOutRefundNotifications } from "@/lib/fanout";
import { enqueueChannelPostEvent } from "../../queues/channelPosts";
import { cursorTimestamp, isCursorTimestamp, pageResult, parsePageParams } from "@/lib/pagination";

export const adminSponsorsRoute = new Hono<AppEnv>();
export const adminCampaignsRoute = new Hono<AppEnv>();

const NOTE_SCHEMA: Schema = {
  note: { type: "string", nullable: true, error: "invalid_note" },
  reason: { type: "string", nullable: true, error: "invalid_note" },
};

async function reviewNote(c: { req: { text: () => Promise<string> } }) {
  const parsed = await parseSchemaBody(c.req, NOTE_SCHEMA, { allowEmpty: true });
  if (!parsed.ok) return { note: null, error: parsed.error, field: parsed.field };
  const raw = parsed.body.note ?? parsed.body.reason;
  if (raw === undefined || raw === null || raw === "") return { note: null, error: null };
  const note = boundedString(raw, 500);
  return note ? { note, error: null } : { note: null, error: "invalid_note" };
}

function queueQuery(
  query: (k: string) => string | undefined,
  allowed: string[],
  fallback: string,
): { status: string; limit: number; cursor: unknown[] | null } | { error: string } {
  const raw = query("status");
  const status = raw === undefined || raw === "" ? fallback : raw;
  if (!allowed.includes(status)) return { error: "invalid_status" };
  const page = parsePageParams(query, 50, 200);
  if (!page) return { error: "invalid_pagination" };
  const k = page.cursor;
  if (k && !(k.length === 2 && isCursorTimestamp(k[0]) && isUuid(k[1] as string))) {
    return { error: "invalid_cursor" };
  }
  return { status, limit: page.limit, cursor: k };
}

// ---------- Sponsors ----------

/** GET /api/admin/sponsors?status=pending|verified|rejected|banned */
adminSponsorsRoute.get("/", requireAdminAuth(), async (c) => {
  const q = queueQuery(
    (k) => c.req.query(k),
    ["pending", "verified", "rejected", "banned"],
    "pending",
  );
  if ("error" in q) return c.json({ error: q.error }, 400);
  const sql = db(c);
  const rows = await sql<(SponsorRow & { username: string | null; cursor_ts: string })[]>`
    select ${sponsorColumns(sql, "s")}, u.username,
           to_char(s.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_ts
    from sponsors s join users u on u.telegram_id = s.user_id
    where s.status = ${q.status}
      ${q.cursor ? sql`and (s.created_at, s.id) > (${q.cursor[0] as string}::timestamptz, ${q.cursor[1] as string}::uuid)` : sql``}
    order by s.created_at asc, s.id asc limit ${q.limit + 1}
  `;
  const { page, nextCursor } = pageResult(rows, q.limit, (r) => [
    cursorTimestamp(r, r.created_at),
    r.id,
  ]);
  const stats = await loadSponsorStatsMany(
    sql,
    page.map((r) => r.id),
  );
  const sponsors = page.map((r) => ({
    ...toSponsorResponse(r, stats.get(r.id)),
    username: r.username,
  }));
  return c.json({ sponsors, nextCursor });
});

adminSponsorsRoute.get("/:id", requireAdminAuth(), async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "invalid_id" }, 400);
  const sql = db(c);
  const [sponsor] = await sql<SponsorRow[]>`
    select ${sponsorColumns(sql)} from sponsors where id = ${id}
  `;
  if (!sponsor) return c.json({ error: "sponsor_not_found" }, 404);
  const [stats, campaigns, settings] = await Promise.all([
    loadSponsorStats(sql, sponsor.id),
    sql<CampaignRow[]>`
      select ${campaignColumns(sql)} from campaigns
      where sponsor_id = ${id} order by created_at desc limit 50
    `,
    loadSettings(sql),
  ]);
  const economics = sponsorEconomicsFromSettings(settings);
  return c.json({
    sponsor: toSponsorResponse(sponsor, stats),
    campaigns: campaigns.map((r) =>
      toCampaignResponse(
        r,
        quoteForCampaign(r, economics, Number(settings.default_ticket_price_usd)),
      ),
    ),
  });
});

function sponsorAction(action: "approve" | "reject" | "ban" | "unban") {
  return async (c: {
    req: { param: (k: string) => string; text: () => Promise<string> };
    env: AppEnv["Bindings"];
    var: { admin: { sub: string } };
    json: (body: unknown, status?: number) => Response;
  }) => {
    const id = c.req.param("id");
    if (!isUuid(id)) return c.json({ error: "invalid_id" }, 400);
    const { note, error } = await reviewNote(c);
    if (error) return c.json({ error }, 400);
    if ((action === "reject" || action === "ban") && !note) {
      return c.json({ error: "invalid_note", message: "A note/reason is required." }, 400);
    }
    const sql = db(c as never);
    try {
      const sponsor = await sql.begin(async (tx) => {
        const [existing] = await tx<SponsorRow[]>`
          select ${sponsorColumns(tx)} from sponsors where id = ${id} for update
        `;
        if (!existing) throw new RouteError(404, "sponsor_not_found");
        let updated: SponsorRow | undefined;
        if (action === "approve") {
          if (existing.status === "verified") return existing; // idempotent
          if (existing.status !== "pending") {
            throw new RouteError(409, "invalid_campaign_status", undefined, {
              status: existing.status,
            });
          }
          [updated] = await tx<SponsorRow[]>`
            update sponsors set status = 'verified', verified_at = now(),
              verify_method = coalesce(verify_method, 'manual'),
              reverify_required = false, reviewed_by = ${c.var.admin.sub},
              reviewed_at = now(), review_note = ${note}, updated_at = now()
            where id = ${id} returning ${sponsorColumns(tx)}
          `;
        } else if (action === "reject") {
          if (existing.status !== "pending") {
            throw new RouteError(409, "invalid_campaign_status", undefined, {
              status: existing.status,
            });
          }
          [updated] = await tx<SponsorRow[]>`
            update sponsors set status = 'rejected', reviewed_by = ${c.var.admin.sub},
              reviewed_at = now(), review_note = ${note}, updated_at = now()
            where id = ${id} returning ${sponsorColumns(tx)}
          `;
        } else if (action === "ban") {
          if (existing.status === "banned") return existing;
          [updated] = await tx<SponsorRow[]>`
            update sponsors set status = 'banned', banned_at = now(),
              ban_reason = ${note}, reviewed_by = ${c.var.admin.sub},
              reviewed_at = now(), updated_at = now()
            where id = ${id} returning ${sponsorColumns(tx)}
          `;
        } else {
          if (existing.status !== "banned") return existing;
          [updated] = await tx<SponsorRow[]>`
            update sponsors set status = case when verified_at is null then 'pending' else 'verified' end,
              banned_at = null,
              ban_reason = null, reviewed_by = ${c.var.admin.sub},
              reviewed_at = now(), updated_at = now()
            where id = ${id} returning ${sponsorColumns(tx)}
          `;
        }
        if (!updated) throw new RouteError(404, "sponsor_not_found");
        await writeAdminAudit(tx, {
          adminId: c.var.admin.sub,
          action: `sponsor.${action}`,
          entityType: "sponsor",
          entityId: id,
          metadata: { channelUsername: existing.channel_username, note },
        });
        const messages = {
          approve: ["sponsor_approved", notificationText("sponsor_approved", {})],
          reject: ["sponsor_rejected", notificationText("sponsor_rejected", { note: note ?? "" })],
          ban: ["sponsor_banned", notificationText("sponsor_banned", { note: note ?? "" })],
          unban: ["sponsor_unbanned", notificationText("sponsor_unbanned", {})],
        } as const;
        const [type, text] = messages[action];
        await enqueueNotification(tx, {
          userId: existing.user_id,
          type,
          text,
          metadata: { sponsorId: id },
        });
        return updated;
      });
      dispatchOutboxSoon(sql, c.env);
      let fresh = sponsor;
      if (action === "approve" && sponsorVerificationApiEnabled(c.env)) {
        await refreshChannelProfile(sql, c.env.BOT_TOKEN, sponsor);
        const [row] = await sql<SponsorRow[]>`
          select ${sponsorColumns(sql)} from sponsors where id = ${id}
        `;
        fresh = row ?? sponsor;
      }
      const stats = await loadSponsorStats(sql, fresh.id);
      return c.json({ sponsor: toSponsorResponse(fresh, stats) });
    } catch (err) {
      if (err instanceof RouteError) return routeErrorResponse(c as never, err);
      throw err;
    }
  };
}
adminSponsorsRoute.post("/:id/approve", requireAdminAuth(), sponsorAction("approve"));
adminSponsorsRoute.post("/:id/reject", requireAdminAuth(), sponsorAction("reject"));
adminSponsorsRoute.post("/:id/ban", requireAdminAuth(), sponsorAction("ban"));
adminSponsorsRoute.post("/:id/unban", requireAdminAuth(), sponsorAction("unban"));

// ---------- Campaigns ----------

/** GET /api/admin/campaigns?status=pending_review|awaiting_escrow|live|... */
adminCampaignsRoute.get("/", requireAdminAuth(), async (c) => {
  const q = queueQuery(
    (k) => c.req.query(k),
    [
      "pending_review",
      "awaiting_escrow",
      "rejected",
      "cancelled",
      "expired",
      "live",
      "settled",
      "refunded",
      "voided",
    ],
    "pending_review",
  );
  if ("error" in q) return c.json({ error: q.error }, 400);
  const sql = db(c);
  const settings = await loadSettings(sql);
  const economics = sponsorEconomicsFromSettings(settings);
  const rows = await sql<
    (CampaignRow & { channel_username: string; channel_title: string | null; cursor_ts: string })[]
  >`
    select ${campaignColumns(sql, "c")}, s.channel_username, s.channel_title,
           to_char(c.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_ts
    from campaigns c join sponsors s on s.id = c.sponsor_id
    where c.status = ${q.status}
      ${q.cursor ? sql`and (c.created_at, c.id) > (${q.cursor[0] as string}::timestamptz, ${q.cursor[1] as string}::uuid)` : sql``}
    order by c.created_at asc, c.id asc limit ${q.limit + 1}
  `;
  const { page, nextCursor } = pageResult(rows, q.limit, (r) => [
    cursorTimestamp(r, r.created_at),
    r.id,
  ]);
  return c.json({
    campaigns: page.map((r) => ({
      ...toCampaignResponse(
        r,
        quoteForCampaign(r, economics, Number(settings.default_ticket_price_usd)),
      ),
      channelUsername: r.channel_username,
      channelTitle: r.channel_title,
      displayImageUrl: displayImageUrl(r.image_url, r.channel_username),
    })),
    nextCursor,
  });
});

adminCampaignsRoute.get("/:id", requireAdminAuth(), async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "invalid_id" }, 400);
  const sql = db(c);
  const [campaign] = await sql<CampaignRow[]>`
    select ${campaignColumns(sql)} from campaigns where id = ${id}
  `;
  if (!campaign) return c.json({ error: "campaign_not_found" }, 404);
  const [sponsor] = await sql<SponsorRow[]>`
    select ${sponsorColumns(sql)} from sponsors where id = ${campaign.sponsor_id}
  `;
  const settings = await loadSettings(sql);
  return c.json({
    campaign: toCampaignResponse(
      campaign,
      quoteForCampaign(
        campaign,
        sponsorEconomicsFromSettings(settings),
        Number(settings.default_ticket_price_usd),
      ),
    ),
    sponsor: sponsor ? toSponsorResponse(sponsor) : null,
  });
});

/**
 * POST /api/admin/campaigns/:id/approve — snapshot economics, enforce
 * prize + weekly caps (approved/live in last 7 days), open escrow window.
 */
adminCampaignsRoute.post("/:id/approve", requireAdminAuth(), async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "invalid_id" }, 400);
  const { note, error } = await reviewNote(c);
  if (error) return c.json({ error }, 400);
  const sql = db(c);
  try {
    const campaign = await sql.begin(async (tx) => {
      const [existing] = await tx<CampaignRow[]>`
        select ${campaignColumns(tx)} from campaigns where id = ${id} for update
      `;
      if (!existing) throw new RouteError(404, "campaign_not_found");
      if (existing.status === "awaiting_escrow") return existing; // idempotent
      if (existing.status !== "pending_review") {
        throw new RouteError(409, "invalid_campaign_status", undefined, {
          status: existing.status,
        });
      }
      const [sponsor] = await tx<SponsorRow[]>`
        select ${sponsorColumns(tx)} from sponsors where id = ${existing.sponsor_id} for update
      `;
      if (!sponsor || sponsor.status !== "verified") {
        throw new RouteError(409, "sponsor_not_verified");
      }
      const settings = await loadSettings(tx);
      const economics = sponsorEconomicsFromSettings(settings);
      const caps = sponsorCaps(economics, sponsor.first_successful_draw_at != null);
      if (Number(existing.prize_value_usd) > caps.maxPrizeUsd) {
        throw new RouteError(409, "sponsor_prize_cap_exceeded", undefined, {
          maxPrizeUsd: caps.maxPrizeUsd,
        });
      }
      const [count] = await tx<{ n: string }[]>`
        select count(*) as n from campaigns
        where sponsor_id = ${sponsor.id} and id <> ${id}
          and status in ('awaiting_escrow','live','settled','refunded','voided')
          and approved_at >= now() - interval '7 days'
      `;
      if (Number(count?.n ?? 0) >= caps.weeklyCap) {
        throw new RouteError(409, "sponsor_weekly_cap_reached", undefined, {
          weeklyCap: caps.weeklyCap,
        });
      }
      const quote = quoteCampaign({
        prizeValueUsd: Number(existing.prize_value_usd),
        ticketPriceUsd: Number(settings.default_ticket_price_usd),
        economics,
      });
      const [updated] = await tx<CampaignRow[]>`
        update campaigns set status = 'awaiting_escrow',
          margin_pct = ${economics.marginPct / 100}, share_bps = ${economics.shareBps},
          ticket_price_usd = ${quote.ticketPriceUsd}, ticket_count = ${quote.ticketCount},
          reroll_threshold = ${quote.thresholdTicketCount},
          listing_fee_usd = ${economics.listingFeeUsd},
          escrow_status = 'awaiting', escrow_amount_usd = ${quote.escrowDueUsd},
          escrow_expires_at = now() + make_interval(hours => ${economics.escrowExpiryHours}),
          reviewed_by = ${c.var.admin.sub}, reviewed_at = now(),
          review_note = ${note}, approved_at = now(), updated_at = now()
        where id = ${id} and status = 'pending_review'
        returning ${campaignColumns(tx)}
      `;
      if (!updated) throw new RouteError(409, "invalid_campaign_status");
      await writeAdminAudit(tx, {
        adminId: c.var.admin.sub,
        action: "campaign.approve",
        entityType: "campaign",
        entityId: id,
        metadata: {
          prizeValueUsd: Number(existing.prize_value_usd),
          ticketCount: quote.ticketCount,
          thresholdTicketCount: quote.thresholdTicketCount,
          escrowDueUsd: quote.escrowDueUsd,
          marginPct: economics.marginPct,
          shareBps: economics.shareBps,
        },
      });
      await enqueueNotification(tx, {
        userId: sponsor.user_id,
        type: "campaign_approved",
        text: notificationText("campaign_approved", {
          title: existing.title,
          escrowDueUsd: quote.escrowDueUsd,
          escrowExpiryHours: economics.escrowExpiryHours,
        }),
        metadata: { campaignId: id },
      });
      return updated;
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
      ),
    });
  } catch (err) {
    if (err instanceof RouteError) return routeErrorResponse(c, err);
    throw err;
  }
});

adminCampaignsRoute.post("/:id/reject", requireAdminAuth(), async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "invalid_id" }, 400);
  const { note, error } = await reviewNote(c);
  if (error) return c.json({ error }, 400);
  if (!note) return c.json({ error: "invalid_note", message: "A note is required." }, 400);
  const sql = db(c);
  try {
    const campaign = await sql.begin(async (tx) => {
      const [existing] = await tx<CampaignRow[]>`
        select ${campaignColumns(tx)} from campaigns where id = ${id} for update
      `;
      if (!existing) throw new RouteError(404, "campaign_not_found");
      if (existing.status !== "pending_review") {
        throw new RouteError(409, "invalid_campaign_status", undefined, {
          status: existing.status,
        });
      }
      const [updated] = await tx<CampaignRow[]>`
        update campaigns set status = 'rejected', reviewed_by = ${c.var.admin.sub},
          reviewed_at = now(), review_note = ${note}, updated_at = now()
        where id = ${id} returning ${campaignColumns(tx)}
      `;
      if (!updated) throw new RouteError(404, "campaign_not_found");
      const [sponsor] = await tx<{ user_id: string }[]>`
        select user_id from sponsors where id = ${existing.sponsor_id}
      `;
      await writeAdminAudit(tx, {
        adminId: c.var.admin.sub,
        action: "campaign.reject",
        entityType: "campaign",
        entityId: id,
        metadata: { note },
      });
      if (sponsor) {
        await enqueueNotification(tx, {
          userId: sponsor.user_id,
          type: "campaign_rejected",
          text: notificationText("campaign_rejected", { title: existing.title, note }),
          metadata: { campaignId: id },
        });
      }
      return updated;
    });
    dispatchOutboxSoon(sql, c.env);
    return c.json({ campaign: toCampaignResponse(campaign, null) });
  } catch (err) {
    if (err instanceof RouteError) return routeErrorResponse(c, err);
    throw err;
  }
});

/** POST /api/admin/campaigns/:id/escrow/confirm — manual receipt verified. */
adminCampaignsRoute.post("/:id/escrow/confirm", requireAdminAuth(), async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "invalid_id" }, 400);
  const { note, error } = await reviewNote(c);
  if (error) return c.json({ error }, 400);
  const sql = db(c);
  try {
    const result = await sql.begin(async (tx) => {
      const [campaign] = await tx<CampaignRow[]>`
        select ${campaignColumns(tx)} from campaigns where id = ${id} for update
      `;
      if (!campaign) throw new RouteError(404, "campaign_not_found");
      if (campaign.status === "live" && campaign.escrow_status === "locked") {
        return { campaign, item: null as ItemRow | null }; // idempotent replay
      }
      if (campaign.status !== "awaiting_escrow" || campaign.escrow_status !== "pending_review") {
        throw new RouteError(409, "escrow_not_awaiting", undefined, {
          status: campaign.status,
          escrowStatus: campaign.escrow_status,
        });
      }
      const [sponsor] = await tx<SponsorRow[]>`
        select ${sponsorColumns(tx)} from sponsors where id = ${campaign.sponsor_id}
      `;
      if (!sponsor) throw new RouteError(404, "sponsor_not_found");
      const locked = await lockEscrowAndGoLive(tx, {
        campaign,
        sponsor,
        method: "manual",
        receiptReference: campaign.escrow_receipt_reference,
        receiptUrl: campaign.escrow_receipt_url,
        reviewedBy: c.var.admin.sub,
      });
      // E7 live post (guarded/deduped/savepointed; reconciler backstop).
      await enqueueChannelPostEvent(
        tx,
        { campaignId: id, event: "live", botUsername: c.env.BOT_USERNAME },
        (t, notificationId) => enqueueOutbox(t, { type: "send_notification", notificationId }),
      );
      await writeAdminAudit(tx, {
        adminId: c.var.admin.sub,
        action: "campaign.escrow_confirm",
        entityType: "campaign",
        entityId: id,
        metadata: { receiptReference: campaign.escrow_receipt_reference, note },
      });
      return locked;
    });
    dispatchOutboxSoon(sql, c.env);
    return c.json({
      campaign: toCampaignResponse(result.campaign, null),
      itemId: result.item?.id ?? result.campaign.item_id,
    });
  } catch (err) {
    if (err instanceof RouteError) return routeErrorResponse(c, err);
    throw err;
  }
});

/** POST /api/admin/campaigns/:id/escrow/reject — receipt fake/wrong (scenario 4). */
adminCampaignsRoute.post("/:id/escrow/reject", requireAdminAuth(), async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "invalid_id" }, 400);
  const { note, error } = await reviewNote(c);
  if (error) return c.json({ error }, 400);
  if (!note) return c.json({ error: "invalid_note", message: "A note is required." }, 400);
  const sql = db(c);
  try {
    const campaign = await sql.begin(async (tx) => {
      const [existing] = await tx<CampaignRow[]>`
        select ${campaignColumns(tx)} from campaigns where id = ${id} for update
      `;
      if (!existing) throw new RouteError(404, "campaign_not_found");
      if (existing.status !== "awaiting_escrow" || existing.escrow_status !== "pending_review") {
        throw new RouteError(409, "escrow_not_awaiting", undefined, {
          status: existing.status,
          escrowStatus: existing.escrow_status,
        });
      }
      const [updated] = await tx<CampaignRow[]>`
        update campaigns set escrow_status = 'awaiting', escrow_method = null,
          escrow_receipt_reference = null, escrow_receipt_url = null,
          escrow_submitted_at = null, escrow_reviewed_by = ${c.var.admin.sub},
          escrow_reviewed_at = now(), escrow_review_note = ${note}, updated_at = now()
        where id = ${id} returning ${campaignColumns(tx)}
      `;
      if (!updated) throw new RouteError(404, "campaign_not_found");
      const [sponsor] = await tx<{ user_id: string }[]>`
        select user_id from sponsors where id = ${existing.sponsor_id}
      `;
      await writeAdminAudit(tx, {
        adminId: c.var.admin.sub,
        action: "campaign.escrow_reject",
        entityType: "campaign",
        entityId: id,
        metadata: { note, receiptReference: existing.escrow_receipt_reference },
      });
      if (sponsor) {
        await enqueueNotification(tx, {
          userId: sponsor.user_id,
          type: "campaign_escrow_rejected",
          text: notificationText("campaign_escrow_rejected", { title: existing.title, note }),
          metadata: { campaignId: id },
        });
      }
      return updated;
    });
    dispatchOutboxSoon(sql, c.env);
    return c.json({ campaign: toCampaignResponse(campaign, null) });
  } catch (err) {
    if (err instanceof RouteError) return routeErrorResponse(c, err);
    throw err;
  }
});

/**
 * POST /api/admin/campaigns/:id/void — fraud/takedown (scenarios 14/15/24):
 * live campaign voided pre-draw, buyers refunded in full set-based, escrow
 * HELD pending admin disposition (release-share releases it). Completed
 * draws cannot void (prize already paid; use admin adjustment).
 */
adminCampaignsRoute.post("/:id/void", requireAdminAuth(), async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "invalid_id" }, 400);
  const { note, error } = await reviewNote(c);
  if (error) return c.json({ error }, 400);
  if (!note) return c.json({ error: "invalid_note", message: "A reason is required." }, 400);
  const sql = db(c);
  try {
    const campaign = await sql.begin(async (tx) => {
      // Lock order item -> campaign, matching the draw consumer; locking
      // campaign first here deadlocked against a concurrent draw/refund.
      const [peek] = await tx<{ item_id: string | null; status: string }[]>`
        select item_id, status from campaigns where id = ${id}
      `;
      if (!peek) throw new RouteError(404, "campaign_not_found");
      const [item] = peek.item_id
        ? await tx<ItemRow[]>`
            select ${itemColumns(tx)} from items where id = ${peek.item_id} for update
          `
        : [undefined];
      const [existing] = await tx<CampaignRow[]>`
        select ${campaignColumns(tx)} from campaigns where id = ${id} for update
      `;
      if (!existing) throw new RouteError(404, "campaign_not_found");
      if (existing.status === "voided") return existing;
      if (existing.status !== "live" || !existing.item_id) {
        throw new RouteError(409, "invalid_campaign_status", undefined, {
          status: existing.status,
        });
      }
      if (!item || ["completed", "rerolled"].includes(item.status)) {
        throw new RouteError(409, "invalid_campaign_status", undefined, {
          status: item?.status ?? existing.status,
          message: "Draw already completed; prize payout cannot be voided.",
        });
      }
      await tx`update items set status = 'refunded', is_paused = true where id = ${item.id}`;
      await tx`
        insert into wallet_transactions (user_id, amount_usd, type, reference_id)
        select user_id, count(*) * ${Number(item.ticket_price_usd)}::numeric, 'refund', ${item.id}
        from tickets where item_id = ${item.id}
        group by user_id
        on conflict (user_id, type, reference_id) where reference_id is not null
          and type in ('topup_crypto','topup_stars','topup_irr','topup_manual','refund','payout',
                       'referral_bonus','first_charge_bonus','withdrawal_hold','withdrawal_refund',
                       'escrow_hold','escrow_release','escrow_payout','sponsor_share','listing_fee')
        do nothing
      `;
      await fanOutRefundNotifications(tx, {
        itemId: item.id,
        text: refundNotificationText(item.title, "voided"),
        metadata: { itemId: item.id, campaignId: id },
      });
      const revenueUsd = Math.round(item.tickets_sold * Number(item.ticket_price_usd) * 100) / 100;
      const [updated] = await tx<CampaignRow[]>`
        update campaigns set status = 'voided', escrow_status = 'held',
          settlement_status = 'held', revenue_usd = ${revenueUsd},
          reimbursement_usd = ${Number(existing.prize_value_usd)},
          sponsor_share_usd = 0, platform_share_usd = 0,
          share_held_reason = ${`voided: ${note}`}, settled_at = now(), updated_at = now()
        where id = ${id} and status = 'live'
        returning ${campaignColumns(tx)}
      `;
      if (!updated) throw new RouteError(409, "invalid_campaign_status");
      const [sponsor] = await tx<{ user_id: string }[]>`
        select user_id from sponsors where id = ${existing.sponsor_id}
      `;
      await writeAdminAudit(tx, {
        adminId: c.var.admin.sub,
        action: "campaign.void",
        entityType: "campaign",
        entityId: id,
        metadata: { note, ticketsSold: item.tickets_sold, revenueUsd },
      });
      if (sponsor) {
        await enqueueNotification(tx, {
          userId: sponsor.user_id,
          type: "campaign_voided",
          text: notificationText("campaign_voided", { title: existing.title, note }),
          metadata: { campaignId: id },
        });
      }
      return updated;
    });
    dispatchOutboxSoon(sql, c.env);
    return c.json({ campaign: toCampaignResponse(campaign, null) });
  } catch (err) {
    if (err instanceof RouteError) return routeErrorResponse(c, err);
    throw err;
  }
});

/** POST /api/admin/campaigns/:id/release-share — release held credits. */
adminCampaignsRoute.post("/:id/release-share", requireAdminAuth(), async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "invalid_id" }, 400);
  const { error } = await reviewNote(c);
  if (error) return c.json({ error }, 400);
  const sql = db(c);
  try {
    const campaign = await sql.begin((tx) => releaseHeldSettlement(tx, id, c.var.admin.sub));
    dispatchOutboxSoon(sql, c.env);
    return c.json({ campaign: toCampaignResponse(campaign, null) });
  } catch (err) {
    if (err instanceof RouteError) return routeErrorResponse(c, err);
    throw err;
  }
});

/**
 * POST /api/admin/campaigns/:id/end — admin end-now on the campaign's item
 * (existing deadline semantics: draw at/above threshold, else refund).
 */
adminCampaignsRoute.post("/:id/end", requireAdminAuth(), async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "invalid_id" }, 400);
  const { note, error } = await reviewNote(c);
  if (error) return c.json({ error }, 400);
  const sql = db(c);
  try {
    const campaign = await sql.begin(async (tx) => {
      // Lock order item -> campaign (see void).
      const [peek] = await tx<{ item_id: string | null }[]>`
        select item_id from campaigns where id = ${id}
      `;
      if (!peek) throw new RouteError(404, "campaign_not_found");
      const [item] = peek.item_id
        ? await tx<ItemRow[]>`
            select ${itemColumns(tx)} from items where id = ${peek.item_id} for update
          `
        : [undefined];
      const [existing] = await tx<CampaignRow[]>`
        select ${campaignColumns(tx)} from campaigns where id = ${id} for update
      `;
      if (!existing) throw new RouteError(404, "campaign_not_found");
      if (existing.status !== "live" || !existing.item_id) {
        throw new RouteError(409, "invalid_campaign_status", undefined, {
          status: existing.status,
        });
      }
      if (!item) throw new RouteError(404, "item_not_found");
      if (item.status === "open") {
        await tx`
          update items set status = 'drawing', is_paused = false,
            ends_at = least(ends_at, now())
          where id = ${item.id} and status = 'open'
        `;
        await enqueueOutbox(tx, { type: "execute_draw", itemId: item.id });
      }
      await writeAdminAudit(tx, {
        adminId: c.var.admin.sub,
        action: "campaign.end",
        entityType: "campaign",
        entityId: id,
        metadata: { note, itemStatus: item.status, ticketsSold: item.tickets_sold },
      });
      return existing;
    });
    dispatchOutboxSoon(sql, c.env);
    return c.json({ campaign: toCampaignResponse(campaign, null) });
  } catch (err) {
    if (err instanceof RouteError) return routeErrorResponse(c, err);
    throw err;
  }
});
