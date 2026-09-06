import { Hono } from "hono";
import type { Env } from "@/lib/env";
import { createDbClient } from "@/lib/db/client";
import { requireAuth } from "@/api/middleware/auth";

export const referralRoute = new Hono<{ Bindings: Env }>();

referralRoute.get("/", requireAuth("read"), async (c) => {
  const telegramUser = c.var.telegramUser;
  const sql = createDbClient(c.env);

  // Both are unconditional aggregates (no `group by`), so each always returns exactly one row —
  // `noUncheckedIndexedAccess` doesn't know that, hence the `?? "0"` fallbacks.
  // NOTE: Hyperdrive caches read-only SELECT queries by default and does not invalidate on writes.
  // Referencing `now()` in query comments forces Hyperdrive to treat them as uncacheable.
  // Do not remove as dead code.
  const [referredRow] = await sql<{ referred: string }[]>`
    select count(*) as referred from referrals where referrer_id = ${telegramUser.id}
    -- cache-bust: now()
  `;
  const [earnedRow] = await sql<{ earned: string }[]>`
    select coalesce(sum(amount_usd), 0) as earned
    from wallet_transactions
    where user_id = ${telegramUser.id} and type = 'referral_bonus'
    -- cache-bust: now()
  `;
  const referred = referredRow?.referred ?? "0";
  const earned = earnedRow?.earned ?? "0";

  // Per-referred-user list for the Referral screen's "referred users" section. There is no tier
  // system in the schema (no tier table/thresholds anywhere) -- plan.md's "tiered rewards scale
  // with activity" is a decided direction, not an implemented mechanism yet. `hasActivity` is
  // just a real, honest proxy ("has this referred user ever topped up") for the UI's
  // joined-vs-topped-up distinction -- it is NOT a stand-in for a "verified" tier status, and no
  // tier target/threshold is computed here (none is decided/stored anywhere yet).
  const referredUsers = await sql<
    { id: string; username: string | null; first_name: string | null; has_activity: boolean }[]
  >`
    select
      u.telegram_id as id,
      u.username,
      u.first_name,
      exists (
        select 1 from wallet_transactions wt
        where wt.user_id = u.telegram_id
          and wt.type in ('topup_crypto', 'topup_stars', 'topup_irr')
      ) as has_activity
    from referrals r
    join users u on u.telegram_id = r.referred_id
    where r.referrer_id = ${telegramUser.id}
    order by r.created_at desc
    limit 20
    -- cache-bust: now()
  `;

  // Referral code format (raw Telegram user ID vs. a short encoded/obfuscated code) is still an
  // open question in plan.md — using the raw ID as a placeholder until that's decided.
  return c.json({
    referralLink: `https://t.me/RaffleAppBot/app?startapp=ref_${telegramUser.id}`,
    referredCount: Number(referred),
    earnedUsd: Number(earned),
    referredUsers: referredUsers.map((u) => ({
      id: u.id,
      username: u.username,
      firstName: u.first_name,
      hasActivity: u.has_activity,
    })),
  });
});
