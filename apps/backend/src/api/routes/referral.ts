import { Hono } from "hono";
import type { Env } from "@/lib/env";
import { createDbClient } from "@/lib/db/client";
import { requireAuth } from "@/api/middleware/auth";
import { attributeReferral } from "@/lib/users/attribution";
import { parseJsonBody } from "@/lib/http";
import { isFiniteNumber, pageResult, parsePageParams } from "@/lib/pagination";

export const referralRoute = new Hono<{ Bindings: Env }>();

// GET /api/referral — opaque-code link (no raw Telegram IDs anywhere in the response),
// counts, earnings, and referred users without their Telegram IDs.
referralRoute.get("/", requireAuth("read"), async (c) => {
  const telegramUser = c.var.telegramUser;
  const sql = createDbClient(c.env);

  const [me] = await sql<{ referral_code: string | null }[]>`
    select referral_code from users where telegram_id = ${telegramUser.id}
    -- cache-bust: now()
  `;
  const [stats] = await sql<
    {
      referred: string; earned: string; active_referred: string;
      bonuses_awarded: string; pending_bonuses: string; rank: string | null;
    }[]
  >`
    select
      (select count(*) from referrals where referrer_id = ${telegramUser.id}) as referred,
      (select coalesce(sum(amount_usd), 0) from wallet_transactions
        where user_id = ${telegramUser.id} and type = 'referral_bonus') as earned,
      (select count(*) from referrals r where r.referrer_id = ${telegramUser.id}
        and exists (select 1 from wallet_transactions wt where wt.user_id = r.referred_id
          and wt.type in ('topup_crypto','topup_stars','topup_irr','topup_manual')))
        as active_referred,
      (select count(*) from referrals
        where referrer_id = ${telegramUser.id} and bonus_awarded_at is not null)
        as bonuses_awarded,
      (select count(*) from referrals
        where referrer_id = ${telegramUser.id} and bonus_awarded_at is null)
        as pending_bonuses,
      (select count(*) + 1 from (
         select referrer_id, count(*) as c from referrals group by referrer_id
       ) ranked
       where ranked.c > (select count(*) from referrals where referrer_id = ${telegramUser.id}))
        as rank
    -- cache-bust: now()
  `;
  const referredUsers = await sql<
    { username: string | null; first_name: string | null; has_activity: boolean; joined_at: Date }[]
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
    -- cache-bust: now()
  `;

  const botUsername = c.env.BOT_USERNAME ?? "RaffleAppBot";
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
        ? Math.round((Number(stats?.active_referred ?? 0) / Number(stats?.referred ?? 1)) * 10000) / 10000
        : 0,
    // Rank by referred count among all referrers (1 = most); null if no referrals yet.
    rank: Number(stats?.referred ?? 0) > 0 ? Number(stats?.rank ?? 1) : null,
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
  const body = await parseJsonBody<{ code?: unknown; startParam?: unknown }>(c.req);
  if (!body) return c.json({ error: "invalid_json" }, 400);
  const sql = createDbClient(c.env);
  const result = await attributeReferral(
    sql,
    c.var.telegramUser.id,
    body.startParam ?? body.code,
  );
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
  if (
    k &&
    !(k.length === 3 && isFiniteNumber(k[0]) && isFiniteNumber(k[1]) && typeof k[2] === "string")
  ) {
    return c.json({ error: "invalid_cursor" }, 400);
  }
  const me = c.var.telegramUser.id;
  const sql = createDbClient(c.env);
  type Row = {
    referral_code: string;
    first_name: string | null;
    referred_count: string;
    active_count: string;
    earned_usd: string;
    is_me: boolean;
    rank: string;
  };
  const rows = await sql<Row[]>`
    with agg as (
      select u.telegram_id, u.referral_code, u.first_name,
        count(r.referred_id) as referred_count,
        count(r.referred_id) filter (where exists (
          select 1 from wallet_transactions wt where wt.user_id = r.referred_id
            and wt.type in ('topup_crypto','topup_stars','topup_irr','topup_manual')
        )) as active_count,
        coalesce((select sum(amount_usd) from wallet_transactions
          where user_id = u.telegram_id and type = 'referral_bonus'), 0) as earned_usd
      from users u join referrals r on r.referrer_id = u.telegram_id
      where u.referral_code is not null
      group by u.telegram_id, u.referral_code, u.first_name
    ), ranked as (
      select *, rank() over (order by referred_count desc, earned_usd desc) as rank from agg
    )
    select referral_code, first_name, referred_count, active_count, earned_usd, rank,
      (telegram_id = ${me}) as is_me
    from ranked
    ${
      k
        ? sql`where referred_count < ${k[0] as number}
            or (referred_count = ${k[0] as number} and earned_usd < ${k[1] as number}::numeric)
            or (referred_count = ${k[0] as number} and earned_usd = ${k[1] as number}::numeric
                and referral_code > ${k[2] as string})`
        : sql``
    }
    order by referred_count desc, earned_usd desc, referral_code asc
    limit ${page.limit + 1}
    -- cache-bust: now()
  `;
  const { page: pageRows, nextCursor } = pageResult(rows, page.limit, (r) => [
    Number(r.referred_count),
    Number(r.earned_usd),
    r.referral_code,
  ]);
  return c.json({
    leaderboard: pageRows.map((r) => ({
      rank: Number(r.rank),
      displayName: r.first_name?.trim() ? r.first_name.trim().slice(0, 40) : "Player",
      referredCount: Number(r.referred_count),
      activeReferredCount: Number(r.active_count),
      earnedUsd: Number(r.earned_usd),
      isMe: r.is_me,
    })),
    nextCursor,
  });
});
