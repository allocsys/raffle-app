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

  // Referral code format (raw Telegram user ID vs. a short encoded/obfuscated code) is still an
  // open question in plan.md — using the raw ID as a placeholder until that's decided.
  return c.json({
    referralLink: `https://t.me/RaffleAppBot/app?startapp=ref_${telegramUser.id}`,
    referredCount: Number(referred),
    earnedUsd: Number(earned),
  });
});
