import { Hono } from "hono";
import type { AppEnv } from "@/lib/appEnv";
import { db } from "@/lib/db/client";
import { requireAuth } from "@/api/middleware/auth";
import { attributeReferral } from "@/lib/users/attribution";
import { parseSchemaBody } from "@/lib/schema";
import { isFiniteNumber, pageResult, parsePageParams } from "@/lib/pagination";
import { sharedTtlCache } from "@/lib/ttlCache";
import { referralSettingsFromRow, referralTierFor } from "@/lib/economics";

export const referralRoute = new Hono<AppEnv>();

// GET /api/referral — opaque-code link (no raw Telegram IDs anywhere in the response),
// counts, earnings, and referred users without their Telegram IDs.
referralRoute.get("/", requireAuth("read"), async (c) => {
  const telegramUser = c.var.telegramUser;
  const sql = db(c);

  // Independent reads in parallel (item 30); stats are single-pass CTEs and
  // rank counts only referrers ahead via GROUP BY ... HAVING over the
  // covering referrals index (item 12) instead of materialising every
  // referrer's count and filtering in an outer scan.
  const [me, [stats], referredUsers] = await Promise.all([
    // Request-context user row (item 14), shared with any other reader.
    c.var.loadUserRow(),
    sql<
      {
        referred: string;
        earned: string;
        active_referred: string;
        bonuses_awarded: string;
        pending_bonuses: string;
        rank: string | null;
      }[]
    >`
      with mine as (
        select count(*) as referred,
               count(*) filter (where r.bonus_awarded_at is not null) as bonuses_awarded,
               count(*) filter (where r.bonus_awarded_at is null) as pending_bonuses,
               count(*) filter (where exists (
                 select 1 from wallet_transactions wt where wt.user_id = r.referred_id
                   and wt.type in ('topup_crypto','topup_stars','topup_irr','topup_manual')
               )) as active_referred
        from referrals r where r.referrer_id = ${telegramUser.id}
      ), earned as (
        select coalesce(sum(amount_usd), 0) as earned from wallet_transactions
        where user_id = ${telegramUser.id} and type in ('referral_bonus','referral_tier_bonus')
      ), ranked as (
        select count(*) + 1 as rank from (
          select referrer_id from referrals
          group by referrer_id
          having count(*) > (select referred from mine)
        ) ahead
      )
      select mine.referred, mine.active_referred, mine.bonuses_awarded,
             mine.pending_bonuses, earned.earned, ranked.rank
      from mine, earned, ranked
    `,
    sql<
      {
        username: string | null;
        first_name: string | null;
        has_activity: boolean;
        joined_at: Date;
      }[]
    >`
      select u.username, u.first_name, r.created_at as joined_at,
        exists (
          select 1 from wallet_transactions wt
          where wt.user_id = u.telegram_id
            and wt.type in ('topup_crypto', 'topup_stars', 'topup_irr', 'topup_manual')
        ) as has_activity
      from referrals r
      join users u on u.telegram_id = r.referred_id
      where r.referrer_id = ${telegramUser.id}
      order by r.created_at desc
      limit 20
    `,
  ]);

  const [tierRow] = await sql<{ active_buyers: string }[]>`
    select count(distinct r.referred_id) as active_buyers from referrals r
    where r.referrer_id = ${telegramUser.id} and exists (
      select 1 from wallet_transactions wt where wt.user_id = r.referred_id
        and wt.type = 'ticket_purchase')`;
  const [settingsRow] = await sql<
    Record<string, unknown>[]
  >`select * from platform_settings where id = true`;
  const tierSettings = referralSettingsFromRow(settingsRow ?? {});
  const myTier = referralTierFor(Number(tierRow?.active_buyers ?? 0), tierSettings);
  const botUsername = c.env.BOT_USERNAME ?? "SpinLetbot";
  const code = me?.referral_code ?? "";
  return c.json({
    referralCode: code,
    referralLink: `https://t.me/${botUsername}/app?startapp=ref_${code}`,
    referredCount: Number(stats?.referred ?? 0),
    earnedUsd: Number(stats?.earned ?? 0),
    activeReferredCount: Number(stats?.active_referred ?? 0),
    bonusesAwardedCount: Number(stats?.bonuses_awarded ?? 0),
    pendingBonusCount: Number(stats?.pending_bonuses ?? 0),
    conversionRate:
      Number(stats?.referred ?? 0) > 0
        ? Math.round((Number(stats?.active_referred ?? 0) / Number(stats?.referred ?? 1)) * 10000) /
          10000
        : 0,
    // Rank by referred count among all referrers (1 = most); null if no referrals yet.
    rank: Number(stats?.referred ?? 0) > 0 ? Number(stats?.rank ?? 1) : null,
    tier: myTier.tier,
    tierBps: myTier.bps,
    activeBuyerCount: Number(tierRow?.active_buyers ?? 0),
    tierThresholds: {
      bronze: tierSettings.bronzeMinActiveBuyers,
      silver: tierSettings.silverMinActiveBuyers,
      gold: tierSettings.goldMinActiveBuyers,
    },
    referredUsers: referredUsers.map((u) => ({
      username: u.username,
      firstName: u.first_name,
      hasActivity: u.has_activity,
      joinedAt: new Date(u.joined_at).getTime(),
    })),
  });
});

// POST /api/referral/attribute — { code } or { startParam: "ref_<code>" }.
// New users only; validates referrer exists; no raw Telegram IDs in the response.
// Bonus is paid to the referrer on this user's first confirmed top-up.
referralRoute.post("/attribute", requireAuth("write"), async (c) => {
  const parsedBody = await parseSchemaBody(c.req, {
    code: { type: "string", nullable: true, error: "invalid_referral_code" },
    startParam: {
      type: "string",
      nullable: true,
      error: "invalid_referral_code",
    },
  });
  if (!parsedBody.ok) return c.json({ error: parsedBody.error, field: parsedBody.field }, 400);
  const body = parsedBody.body;
  const sql = db(c);
  const result = await attributeReferral(sql, c.var.telegramUser.id, body.startParam ?? body.code);
  if (!result.attributed) {
    const status = result.reason === "referrer_not_found" ? 404 : 409;
    return c.json({ attributed: false, error: result.reason }, status);
  }
  return c.json({ attributed: true });
});

/**
 * GET /api/referral/leaderboard?limit=&cursor=
 * Ranked by referredCount desc, then earnedUsd desc. Display names only — never
 * Telegram IDs or usernames. `isMe` marks the caller's own row.
 * { leaderboard: [{ rank, displayName, referredCount, activeReferredCount,
 *                   earnedUsd, isMe }], nextCursor }
 */
referralRoute.get("/leaderboard", requireAuth("read"), async (c) => {
  const page = parsePageParams((k) => c.req.query(k), 20, 100);
  if (!page) return c.json({ error: "invalid_pagination" }, 400);
  const k = page.cursor;
  const numericKey = (v: unknown, pattern: RegExp) =>
    isFiniteNumber(v) || (typeof v === "string" && pattern.test(v));
  if (
    k &&
    !(
      k.length === 3 &&
      numericKey(k[0], /^\d+$/) &&
      numericKey(k[1], /^-?\d+(?:\.\d+)?$/) &&
      typeof k[2] === "string"
    )
  ) {
    return c.json({ error: "invalid_cursor" }, 400);
  }
  const me = c.var.telegramUser.id;
  const sql = db(c);
  type Row = {
    telegram_id: string;
    referral_code: string;
    first_name: string | null;
    referred_count: string;
    active_count: string;
    active_buyers: string;
    earned_usd: string;
    rank: string;
  };
  // 20s TTL cache (items 12/14): the full-aggregate ranking is shared by
  // every caller; isMe is derived after the cache lookup so one cached page
  // serves all users. Telegram IDs stay server-side (never serialised).
  const cacheKey = `referral:leaderboard:${page.limit}:${k ? JSON.stringify(k) : ""}`;
  const rows = await sharedTtlCache.getOrLoad(
    cacheKey,
    20_000,
    () =>
      sql<Row[]>`
    with agg as (
      select u.telegram_id, u.referral_code, u.first_name,
        count(r.referred_id) as referred_count,
        count(r.referred_id) filter (where exists (
          select 1 from wallet_transactions wt where wt.user_id = r.referred_id
            and wt.type in ('topup_crypto','topup_stars','topup_irr','topup_manual')
        )) as active_count,
        count(distinct r.referred_id) filter (where exists (
          select 1 from wallet_transactions wt where wt.user_id = r.referred_id
            and wt.type = 'ticket_purchase')) as active_buyers,
        coalesce((select sum(amount_usd) from wallet_transactions
          where user_id = u.telegram_id and type in ('referral_bonus','referral_tier_bonus')), 0) as earned_usd
      from users u join referrals r on r.referrer_id = u.telegram_id
      where u.referral_code is not null
      group by u.telegram_id, u.referral_code, u.first_name
    ), ranked as (
      select telegram_id, referral_code, first_name, referred_count, active_count, active_buyers,
             earned_usd, rank() over (order by referred_count desc, earned_usd desc) as rank from agg
    )
    select telegram_id, referral_code, first_name, referred_count, active_count, active_buyers, earned_usd, rank
    from ranked
    ${
      k
        ? sql`where referred_count < ${String(k[0])}::bigint
            or (referred_count = ${String(k[0])}::bigint and earned_usd < ${String(k[1])}::numeric)
            or (referred_count = ${String(k[0])}::bigint and earned_usd = ${String(k[1])}::numeric
                and referral_code > ${k[2] as string})`
        : sql``
    }
    order by referred_count desc, earned_usd desc, referral_code asc
    limit ${page.limit + 1}
  `,
  );
  // Exact bigint/numeric text keys (legacy numeric cursors still parse).
  const [lbSettings] = await sql<
    Record<string, unknown>[]
  >`select * from platform_settings where id = true`;
  const lbTierSettings = referralSettingsFromRow(lbSettings ?? {});
  const { page: pageRows, nextCursor } = pageResult(rows, page.limit, (r) => [
    String(r.referred_count),
    String(r.earned_usd),
    r.referral_code,
  ]);
  return c.json({
    leaderboard: pageRows.map((r) => ({
      rank: Number(r.rank),
      displayName: r.first_name?.trim() ? r.first_name.trim().slice(0, 40) : "Player",
      referredCount: Number(r.referred_count),
      activeReferredCount: Number(r.active_count),
      earnedUsd: Number(r.earned_usd),
      tier: referralTierFor(Number(r.active_buyers ?? 0), lbTierSettings).tier,
      isMe: String(r.telegram_id) === String(me),
    })),
    nextCursor,
  });
});
