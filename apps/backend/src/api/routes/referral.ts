import { Hono } from "hono";
import type { Env } from "@/lib/env";
import { createDbClient } from "@/lib/db/client";
import { requireAuth } from "@/api/middleware/auth";
import { attributeReferral } from "@/lib/users/attribution";
import { parseJsonBody } from "@/lib/http";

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
  const [stats] = await sql<{ referred: string; earned: string }[]>`
    select
      (select count(*) from referrals where referrer_id = ${telegramUser.id}) as referred,
      (select coalesce(sum(amount_usd), 0) from wallet_transactions
        where user_id = ${telegramUser.id} and type = 'referral_bonus') as earned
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
