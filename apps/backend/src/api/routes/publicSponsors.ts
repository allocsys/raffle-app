// Public sponsor profile (P5): GET /api/sponsors/:username and the
// token-free avatar proxy GET /api/sponsors/:username/avatar.
// Public fields only. Only verified sponsors are public; pending /
// rejected / banned / unknown all 404 (no existence oracle for banned
// or rejected applicants). Live campaigns continue to show their badge
// on items even if the sponsor is later banned (scenario 13/16), but
// the standalone profile page is withdrawn.
import { Hono } from "hono";
import type { AppEnv } from "@/lib/appEnv";
import { db } from "@/lib/db/client";
import { requireAuth } from "@/api/middleware/auth";
import { loadSponsorStats } from "@/lib/campaigns";
import { fetchTelegramAvatar } from "@/lib/avatarProxy";
import { refreshChannelProfile, sponsorAvatarPath } from "@/lib/channelMedia";
import { sponsorVerificationApiEnabled } from "@/lib/sponsorVerify";

export const publicSponsorsRoute = new Hono<AppEnv>();

// The avatar endpoint is public, so limit how often a miss calls Telegram.
const BACKFILL_COOLDOWN_MS = 10 * 60 * 1000;
const lastBackfill = new Map<string, number>();

const USERNAME_RE = /^[A-Za-z0-9_]{5,32}$/;

interface PublicSponsorRow {
  id: string;
  channel_username: string;
  channel_title: string | null;
  avatar_url: string | null;
  avatar_file_id: string | null;
  subscriber_count: string | null;
  status: string;
  channel_id: string | null;
}

async function loadVerifiedSponsor(
  sql: ReturnType<typeof db>,
  username: string,
): Promise<PublicSponsorRow | null> {
  const clean = username.replace(/^@/, "");
  if (!USERNAME_RE.test(clean)) return null;
  const [row] = await sql<PublicSponsorRow[]>`
    select id, channel_username, channel_title, avatar_url, avatar_file_id,
           subscriber_count, status, channel_id
    from sponsors
    where lower(channel_username) = lower(${clean}) and status = 'verified'
  `;
  return row ?? null;
}

publicSponsorsRoute.get("/:username", requireAuth("read"), async (c) => {
  const sql = db(c);
  const sponsor = await loadVerifiedSponsor(sql, c.req.param("username"));
  if (!sponsor) return c.json({ error: "sponsor_not_found" }, 404);
  const [stats, live] = await Promise.all([
    loadSponsorStats(sql, sponsor.id),
    sql<
      {
        id: string;
        item_id: string | null;
        title: string;
        prize_value_usd: string;
        status: string;
        ends_at: Date | null;
        tickets_sold: number | null;
        ticket_count: number | null;
      }[]
    >`
      select c.id, c.item_id, c.title, c.prize_value_usd, c.status,
             i.ends_at, i.tickets_sold, i.ticket_count
      from campaigns c left join items i on i.id = c.item_id
      where c.sponsor_id = ${sponsor.id} and c.status in ('live', 'settled')
      order by (c.status = 'live') desc, c.created_at desc
      limit 50
    `,
  ]);
  return c.json({
    sponsor: {
      channelTitle: sponsor.channel_title,
      username: sponsor.channel_username,
      avatarUrl: sponsor.avatar_file_id
        ? sponsorAvatarPath(sponsor.channel_username)
        : (sponsor.avatar_url ?? sponsorAvatarPath(sponsor.channel_username)),
      subscriberCount: sponsor.subscriber_count ? Number(sponsor.subscriber_count) : null,
      campaignsRun: stats.campaignsRun,
      prizesPaidUsd: stats.prizesPaidUsd,
    },
    campaigns: live.map((r) => ({
      id: r.id,
      itemId: r.item_id,
      title: r.title,
      prizeValueUsd: Number(r.prize_value_usd),
      status: r.status,
      endsAt: r.ends_at ? new Date(r.ends_at).getTime() : null,
      ticketsSold: r.tickets_sold,
      ticketCount: r.ticket_count,
    })),
  });
});

// Avatar bytes proxied server-side; the bot token never reaches clients.
// Public (no auth) so <img> tags work; only verified sponsors, cacheable.
publicSponsorsRoute.get("/:username/avatar", async (c) => {
  const sql = db(c);
  const sponsor = await loadVerifiedSponsor(sql, c.req.param("username"));
  if (!sponsor) return c.json({ error: "avatar_not_found" }, 404);
  let avatar = sponsor.avatar_file_id
    ? await fetchTelegramAvatar(c.env.BOT_TOKEN, sponsor.avatar_file_id)
    : null;
  // Missing or stale file_id: fetch the channel picture again.
  if (
    !avatar &&
    sponsorVerificationApiEnabled(c.env) &&
    Date.now() - (lastBackfill.get(sponsor.id) ?? 0) > BACKFILL_COOLDOWN_MS
  ) {
    lastBackfill.set(sponsor.id, Date.now());
    const fileId = await refreshChannelProfile(sql, c.env.BOT_TOKEN, sponsor);
    if (fileId) avatar = await fetchTelegramAvatar(c.env.BOT_TOKEN, fileId);
  }
  if (!avatar) return c.json({ error: "avatar_not_found" }, 404);
  return new Response(avatar.bytes, {
    headers: {
      "Content-Type": avatar.contentType,
      "Cache-Control": "public, max-age=86400, stale-while-revalidate=604800",
      "X-Content-Type-Options": "nosniff",
    },
  });
});
