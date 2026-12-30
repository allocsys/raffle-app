// E7 sponsor channel posts: pure guard/template logic + notification-row
// storage helpers (tx injected; no @/lib imports, unit-testable standalone).
// Storage (no migration): state lives in notifications rows, latest wins.
//  - opt-in: type 'channel_post_opt_in', status 'skipped' (never delivered),
//    metadata { campaignId, sponsorId, optIn, language, reason? }
//  - platform toggle: type 'platform_channel_posts', status 'skipped',
//    metadata { enabled, channel: '@SpinLetbot' }, user_id NULL (no telegram
//    user owns it; waley: verify notifications.user_id nullability/FK)
//  - posts: type 'channel_post', status 'pending', delivered by consumer
//    sendNotification to metadata.channelId; metadata { dedupeKey,
//    campaignId, sponsorId, itemId, event, channelId, language, deepLink,
//    sponsorUserId, platform? }
// State/post rows are inserted read_at=now() so they never inflate the
// sponsor's unread count (they still appear in in-app list history).
// Exactly-once: advisory xact lock on dedupe key + existence check in the
// same tx before insert; reconciler scans are therefore idempotent.
import type postgres from "postgres";

export type ChannelPostEvent = "live" | "ending_soon" | "sold_out" | "winner" | "refund";
export type ChannelPostLanguage = "en" | "fa";
export type ChannelPostSql = postgres.TransactionSql;
export const PLATFORM_CHANNEL = "@SpinLetbot";
export const CHANNEL_POST_MAX_ATTEMPTS = 5; // mirrors consumer MAX_NOTIFICATION_ATTEMPTS
export const ENDING_SOON_WINDOW_MS = 24 * 60 * 60 * 1000;

export function dedupeKey(campaignId: string, event: ChannelPostEvent, platform = false): string {
  return platform
    ? `channel-post:platform:${campaignId}:${event}`
    : `channel-post:${campaignId}:${event}`;
}
export function channelPostDeepLink(
  botUsername: string | null | undefined,
  itemId: string,
): string {
  const bot = (botUsername ?? "SpinLetbot").replace(/^@/, "") || "SpinLetbot";
  return `https://t.me/${bot}?startapp=campaign_${itemId}`;
}
export function normalizeLanguage(value: unknown): ChannelPostLanguage {
  return value === "fa" ? "fa" : "en";
}
/** Masked winner: first name + first letter of username only (stricter than
 *  winners.ts full @username; channel audience is public). Never telegram id. */
export function maskWinnerName(
  firstName: string | null | undefined,
  username: string | null | undefined,
  fallback = "Winner",
): string {
  const first = firstName?.trim();
  const user = username?.trim().replace(/^@/, "");
  const masked = user ? `@${user[0]}***` : null;
  if (first && masked) return `${first} (${masked})`;
  return first ?? masked ?? fallback;
}

export interface SponsorBotAdminState {
  status: string;
  reverifyRequired: boolean;
  botVerifiedAt: Date | string | null;
  channelId: string | number | null;
}
export function botAdminVerified(sponsor: SponsorBotAdminState | null | undefined): boolean {
  return Boolean(
    sponsor?.status === "verified" &&
    !sponsor.reverifyRequired &&
    sponsor.botVerifiedAt != null &&
    sponsor.channelId != null,
  );
}

export interface ShouldPostInput {
  event: ChannelPostEvent;
  platform?: boolean;
  optIn: boolean;
  platformEnabled: boolean;
  sponsor: SponsorBotAdminState | null;
  campaignStatus: string;
  itemStatus: string | null;
  endsAt: Date | string | null;
  startsAt?: Date | string | null;
  now?: Date;
  ticketsSold: number;
  ticketCount: number;
  winnerPresent: boolean;
}
export type ShouldPostResult = { ok: true; reason: "ok" } | { ok: false; reason: string };

/** Acceptance guard. Sponsor posts need opt-in (default off) AND bot-admin
 *  verified; platform posts replace both with the admin toggle (bot-admin
 *  on @SpinLetbot cannot be verified from the bundle — documented risk).
 *  Winner only after settlement; refund only once refunded. */
export function shouldPostEvent(input: ShouldPostInput): ShouldPostResult {
  const no = (reason: string): ShouldPostResult => ({ ok: false, reason });
  const ok: ShouldPostResult = { ok: true, reason: "ok" };
  if (input.platform) {
    if (!input.platformEnabled) return no("platform_disabled");
  } else {
    if (!input.optIn) return no("opt_in_off");
    if (!botAdminVerified(input.sponsor)) return no("bot_not_admin");
  }
  switch (input.event) {
    case "live": {
      if (input.campaignStatus !== "live") return no("campaign_not_live");
      // Scheduled start: the reconciler scan posts once buying opens.
      const starts = input.startsAt ? new Date(input.startsAt).getTime() : 0;
      return starts > (input.now ?? new Date()).getTime() ? no("not_started") : ok;
    }
    case "ending_soon": {
      if (input.campaignStatus !== "live" || input.itemStatus !== "open")
        return no("campaign_not_live");
      const ends = input.endsAt ? new Date(input.endsAt).getTime() : NaN;
      const remaining = ends - (input.now ?? new Date()).getTime();
      return remaining > 0 && remaining <= ENDING_SOON_WINDOW_MS
        ? ok
        : no("outside_ending_soon_window");
    }
    case "sold_out": {
      if (input.campaignStatus !== "live") return no("campaign_not_live");
      const full = input.ticketCount > 0 && input.ticketsSold >= input.ticketCount;
      return input.itemStatus === "sold_out" || full ? ok : no("not_sold_out");
    }
    case "winner":
      if (input.campaignStatus !== "settled") return no("not_settled");
      if (input.itemStatus !== "completed" && input.itemStatus !== "rerolled")
        return no("not_settled");
      return input.winnerPresent ? ok : no("winner_missing");
    case "refund":
      return input.campaignStatus === "refunded" || input.itemStatus === "refunded"
        ? ok
        : no("not_refunded");
  }
}

export interface ChannelPostTextData {
  title: string;
  prizeValueUsd: number;
  ticketPriceUsd?: number | null;
  endsAt?: Date | string | null;
  ticketsSold?: number;
  ticketCount?: number;
  winnerName?: string | null;
  channelName?: string | null;
}
const usd = (n: number) => `$${Number(n).toFixed(2)}`;
export function channelPostButtonText(language: ChannelPostLanguage): string {
  return language === "fa" ? "شرکت در قرعه‌کشی" : "Enter the raffle";
}

/** EN/FA post templates. Deep link rides the inline button, not the text. */
export function renderChannelPost(
  event: ChannelPostEvent,
  language: ChannelPostLanguage,
  data: ChannelPostTextData,
): { title: string; body: string; buttonText: string } {
  const prize = usd(data.prizeValueUsd);
  const ends = data.endsAt ? new Date(data.endsAt).toISOString().slice(0, 10) : null;
  const winner = data.winnerName ?? (language === "fa" ? "برنده" : "Winner");
  const sold = data.ticketsSold ?? 0;
  const total = data.ticketCount ?? sold;
  const price = data.ticketPriceUsd ? usd(data.ticketPriceUsd) : null;
  const en: Record<ChannelPostEvent, { title: string; body: string }> = {
    live: {
      title: `🎟️ ${data.title} is live!`,
      body: `Win ${prize} — prize escrowed and guaranteed.${price ? ` Tickets ${price}.` : ""}${ends ? ` Ends ${ends}.` : ""}`,
    },
    ending_soon: {
      title: `⏰ Last 24 hours: ${data.title}`,
      body: `The ${prize} raffle ends soon${ends ? ` (${ends})` : ""}. ${sold} tickets sold — don't miss out!`,
    },
    sold_out: {
      title: `🔥 Sold out: ${data.title}`,
      body: `All ${total} tickets for the ${prize} prize are gone. The draw is next!`,
    },
    winner: {
      title: `🏆 Winner announced: ${data.title}`,
      body: `Congratulations to ${winner}, who won ${prize}! Thanks to everyone who entered.`,
    },
    refund: {
      title: `↩️ Refunded: ${data.title}`,
      body: `This raffle did not reach its threshold, so every ticket for the ${prize} prize has been refunded in full.`,
    },
  };
  const fa: Record<ChannelPostEvent, { title: string; body: string }> = {
    live: {
      title: `🎟️ قرعه‌کشی «${data.title}» شروع شد!`,
      body: `جایزه ${prize} نزد پلتفرم سپرده و تضمین شده است.${price ? ` قیمت بلیت ${price}.` : ""}${ends ? ` پایان: ${ends}.` : ""}`,
    },
    ending_soon: {
      title: `⏰ ۲۴ ساعت پایانی: «${data.title}»`,
      body: `قرعه‌کشی ${prize} به‌زودی تمام می‌شود${ends ? ` (${ends})` : ""}. تاکنون ${sold} بلیت فروخته شده — از دست ندهید!`,
    },
    sold_out: {
      title: `🔥 تکمیل شد: «${data.title}»`,
      body: `همه ${total} بلیت جایزه ${prize} فروخته شد. قرعه‌کشی در راه است!`,
    },
    winner: {
      title: `🏆 برنده اعلام شد: «${data.title}»`,
      body: `تبریک به ${winner} که جایزه ${prize} را برد! از همه شرکت‌کنندگان ممنونیم.`,
    },
    refund: {
      title: `↩️ بازپرداخت: «${data.title}»`,
      body: `این قرعه‌کشی به حد نصاب نرسید و مبلغ همه بلیت‌های جایزه ${prize} به‌طور کامل برگشت داده شد.`,
    },
  };
  return { ...(language === "fa" ? fa : en)[event], buttonText: channelPostButtonText(language) };
}

export function channelPostStoppedText(
  language: ChannelPostLanguage,
  channelName?: string | null,
): { title: string; body: string } {
  const channel = channelName ? ` ${channelName}` : "";
  return language === "fa"
    ? {
        title: "ارسال خودکار به کانال متوقف شد",
        body: `ربات دیگر مدیر کانال${channel} نیست، پس پست‌های خودکار قرعه‌کشی متوقف شد. برای فعال‌سازی دوباره، ربات را مدیر کانال کنید و در تنظیمات کمپین دوباره روشن کنید.`,
      }
    : {
        title: "Channel posts stopped",
        body: `The bot is no longer an admin of your channel${channel}, so automatic raffle posts were turned off. Re-add the bot as a channel admin and re-enable them in your campaign settings.`,
      };
}

// ---- storage helpers (tx injected by callers) ----
export interface ChannelPostOptInState {
  optIn: boolean;
  language: ChannelPostLanguage;
}
export function parseOptInMetadata(
  metadata: Record<string, unknown> | null | undefined,
): ChannelPostOptInState {
  return { optIn: metadata?.optIn === true, language: normalizeLanguage(metadata?.language) };
}
export async function loadChannelPostOptIn(
  tx: ChannelPostSql,
  campaignId: string,
): Promise<ChannelPostOptInState> {
  const [row] = await tx<{ metadata: Record<string, unknown> }[]>`
    select metadata from notifications
    where type = 'channel_post_opt_in' and metadata->>'campaignId' = ${campaignId}
    order by created_at desc, id desc limit 1`;
  return parseOptInMetadata(row?.metadata);
}
export async function loadPlatformChannelEnabled(tx: ChannelPostSql): Promise<boolean> {
  const [row] = await tx<{ metadata: Record<string, unknown> }[]>`
    select metadata from notifications where type = 'platform_channel_posts'
    order by created_at desc, id desc limit 1`;
  return row?.metadata?.enabled === true;
}
export async function recordChannelPostOptIn(
  tx: ChannelPostSql,
  input: {
    sponsorUserId: string | number;
    campaignId: string;
    sponsorId: string;
    optIn: boolean;
    language: ChannelPostLanguage;
    reason?: string;
  },
): Promise<void> {
  const metadata = {
    campaignId: input.campaignId,
    sponsorId: input.sponsorId,
    optIn: input.optIn,
    language: input.language,
    ...(input.reason ? { reason: input.reason } : {}),
  };
  await tx`
    insert into notifications (user_id, type, title, body, status, metadata, read_at)
    values (${input.sponsorUserId}, 'channel_post_opt_in',
      ${input.optIn ? "Channel posts on" : "Channel posts off"}, '',
      'skipped', ${tx.json(metadata)}, now())`;
}
export async function recordPlatformChannelToggle(
  tx: ChannelPostSql,
  enabled: boolean,
): Promise<void> {
  await tx`
    insert into notifications (user_id, type, title, body, status, metadata, read_at)
    values (null, 'platform_channel_posts',
      ${enabled ? "Platform channel posts on" : "Platform channel posts off"}, '',
      'skipped', ${tx.json({ enabled, channel: PLATFORM_CHANNEL })}, now())`;
}
/** Opt out every campaign of this sponsor whose latest opt-in is on. */
export async function recordChannelPostOptOutsForSponsor(
  tx: ChannelPostSql,
  input: { sponsorId: string; sponsorUserId: string | number; reason: string },
): Promise<number> {
  const rows = await tx<{ metadata: Record<string, unknown> }[]>`
    select metadata from notifications
    where type = 'channel_post_opt_in' and metadata->>'sponsorId' = ${input.sponsorId}
    order by created_at asc, id asc`;
  const latest = new Map<string, ChannelPostOptInState>();
  for (const row of rows) {
    const campaignId = row.metadata?.campaignId;
    if (typeof campaignId === "string") latest.set(campaignId, parseOptInMetadata(row.metadata));
  }
  let count = 0;
  for (const [campaignId, state] of latest) {
    if (!state.optIn) continue;
    await recordChannelPostOptIn(tx, {
      sponsorUserId: input.sponsorUserId,
      campaignId,
      sponsorId: input.sponsorId,
      optIn: false,
      language: state.language,
      reason: input.reason,
    });
    count += 1;
  }
  return count;
}

interface ChannelPostContext {
  campaign_id: string;
  campaign_status: string;
  campaign_title: string;
  prize_value_usd: string;
  sponsor_id: string;
  sponsor_user_id: string;
  sponsor_status: string;
  reverify_required: boolean;
  bot_verified_at: Date | null;
  channel_id: string | number | null;
  channel_username: string | null;
  item_id: string | null;
  item_status: string | null;
  ticket_price_usd: string | null;
  ticket_count: number | null;
  tickets_sold: number | null;
  ends_at: Date | null;
  starts_at: Date | null;
  winner_first_name: string | null;
  winner_username: string | null;
  winner_present: boolean;
}
async function loadContext(tx: ChannelPostSql, campaignId: string) {
  const [row] = await tx<ChannelPostContext[]>`
    select c.id as campaign_id, c.status as campaign_status, c.title as campaign_title,
      c.prize_value_usd, c.sponsor_id, s.user_id as sponsor_user_id,
      s.status as sponsor_status, s.reverify_required, s.bot_verified_at,
      s.channel_id, s.channel_username, i.id as item_id, i.status as item_status,
      i.ticket_price_usd, i.ticket_count, i.tickets_sold, i.ends_at, i.starts_at,
      u.first_name as winner_first_name, u.username as winner_username,
      (d.winner_user_id is not null) as winner_present
    from campaigns c
    join sponsors s on s.id = c.sponsor_id
    left join items i on i.id = c.item_id
    left join draws d on d.item_id = i.id
    left join users u on u.telegram_id = d.winner_user_id
    where c.id = ${campaignId}`;
  return row ?? null;
}

/** Guard + dedupe + insert sponsor/platform posts for one event. Runs in a
 *  savepoint and swallows failures (returns []): a channel-post problem must
 *  never roll back escrow/draw/refund money in the caller tx. enqueueJob
 *  inserts the send_notification outbox job (lib-owned, injected). */
export async function enqueueChannelPostEvent(
  tx: ChannelPostSql,
  input: { campaignId: string; event: ChannelPostEvent; botUsername?: string | null },
  enqueueJob: (tx: ChannelPostSql, notificationId: string) => Promise<unknown>,
): Promise<string[]> {
  try {
    return await tx.savepoint(async (sp) => {
      const ctx = await loadContext(sp, input.campaignId);
      if (!ctx?.item_id) return [];
      const optInState = await loadChannelPostOptIn(sp, input.campaignId);
      const platformEnabled = await loadPlatformChannelEnabled(sp);
      const base = {
        event: input.event,
        optIn: optInState.optIn,
        platformEnabled,
        sponsor: {
          status: ctx.sponsor_status,
          reverifyRequired: ctx.reverify_required,
          botVerifiedAt: ctx.bot_verified_at,
          channelId: ctx.channel_id,
        },
        campaignStatus: ctx.campaign_status,
        itemStatus: ctx.item_status,
        endsAt: ctx.ends_at,
        startsAt: ctx.starts_at,
        ticketsSold: ctx.tickets_sold ?? 0,
        ticketCount: ctx.ticket_count ?? 0,
        winnerPresent: ctx.winner_present,
      };
      const language = optInState.language;
      const text = renderChannelPost(input.event, language, {
        title: ctx.campaign_title,
        prizeValueUsd: Number(ctx.prize_value_usd),
        ticketPriceUsd: ctx.ticket_price_usd ? Number(ctx.ticket_price_usd) : null,
        endsAt: ctx.ends_at,
        ticketsSold: ctx.tickets_sold ?? 0,
        ticketCount: ctx.ticket_count ?? 0,
        winnerName: maskWinnerName(ctx.winner_first_name, ctx.winner_username),
        channelName: ctx.channel_username ? `@${ctx.channel_username}` : null,
      });
      const deepLink = channelPostDeepLink(input.botUsername, ctx.item_id);
      const inserted: string[] = [];
      for (const platform of [false, true]) {
        if (!shouldPostEvent({ ...base, platform }).ok) continue;
        const key = dedupeKey(input.campaignId, input.event, platform);
        await sp`select pg_advisory_xact_lock(hashtext(${key}))`;
        const [existing] = await sp<{ id: string }[]>`
          select id from notifications
          where type = 'channel_post' and metadata->>'dedupeKey' = ${key} limit 1`;
        if (existing) continue;
        const metadata = {
          dedupeKey: key,
          campaignId: input.campaignId,
          sponsorId: ctx.sponsor_id,
          itemId: ctx.item_id,
          event: input.event,
          channelId: platform ? PLATFORM_CHANNEL : ctx.channel_id,
          language,
          deepLink,
          sponsorUserId: ctx.sponsor_user_id,
          ...(platform ? { platform: true } : {}),
        };
        const [row] = await sp<{ id: string }[]>`
          insert into notifications
            (user_id, type, title, body, status, metadata, expires_at, read_at)
          values (${ctx.sponsor_user_id}, 'channel_post', ${text.title}, ${text.body},
            'pending', ${sp.json(metadata)},
            ${input.event === "ending_soon" ? ctx.ends_at : null}, now())
          returning id`;
        if (row) {
          await enqueueJob(sp, row.id);
          inserted.push(row.id);
        }
      }
      return inserted;
    });
  } catch {
    return [];
  }
}

/** Live campaigns that may need live/ending_soon/sold_out posts. 100 per
 *  scan, in random order so already-posted ones can't starve the rest. */
export async function scanChannelPostCandidates(
  tx: ChannelPostSql,
  now: Date = new Date(),
): Promise<{ campaignId: string; events: ChannelPostEvent[] }[]> {
  const rows = await tx<
    {
      campaign_id: string;
      item_status: string;
      ends_at: Date;
      tickets_sold: number;
      ticket_count: number;
    }[]
  >`
    select c.id as campaign_id, i.status as item_status, i.ends_at,
      i.tickets_sold, i.ticket_count
    from campaigns c join items i on i.id = c.item_id
    where c.status = 'live' and i.status in ('open', 'sold_out')
      and ((select metadata->>'optIn' from notifications
            where type = 'channel_post_opt_in'
              and metadata->>'campaignId' = c.id::text
            order by created_at desc, id desc limit 1) = 'true'
        or (select metadata->>'enabled' from notifications
            where type = 'platform_channel_posts'
            order by created_at desc, id desc limit 1) = 'true')
    order by random() limit 100`;
  return rows.map((row) => {
    const events: ChannelPostEvent[] = ["live"];
    const remaining = new Date(row.ends_at).getTime() - now.getTime();
    if (row.item_status === "open" && remaining > 0 && remaining <= ENDING_SOON_WINDOW_MS)
      events.push("ending_soon");
    if (row.item_status === "sold_out" || row.tickets_sold >= row.ticket_count)
      events.push("sold_out");
    return { campaignId: row.campaign_id, events };
  });
}
