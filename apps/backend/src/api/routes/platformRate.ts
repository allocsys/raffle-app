import { Hono } from "hono";
import type { Env } from "@/lib/env";
import { createDbClient } from "@/lib/db/client";
import { requireAuth } from "@/api/middleware/auth";
import { sharedTtlCache } from "@/lib/ttlCache";
import {
  PRIVATE_SHORT_CACHE_CONTROL,
  RATE_CACHE_KEY,
  RATE_CACHE_TTL_MS,
} from "@/lib/displayCache";

export const platformRateRoute = new Hono<{ Bindings: Env }>();

// Miniapp-facing (requireAuth, not requireAdminAuth) read of the single admin-editable
// USD->toman rate. Deliberately a separate, narrower query from adminSettings.ts's
// loadSettingsWithUpdaterName -- that one joins admins for the admin Settings screen's
// "updated by" display and returns platform fields (default ticket price/margin) the miniapp
// has no business reading. This route exists so App.tsx/ItemDetail.tsx/Wallet.tsx stop each
// hardcoding their own copy of the rate (see plan.md backlog) and instead all read the one
// admin-set value the Admin Settings screen writes to platform_settings.
//
// Item 14: DISPLAY quote only — in-process TTL 45s, invalidated on admin
// settings PUT, HTTP private max-age=15. The rate inside money transactions
// is NEVER cached (plan.md): wallet/topup/withdrawal paths read
// platform_settings directly in-transaction and lock the rate at
// submission/request, exactly as before.
platformRateRoute.get("/", requireAuth("read"), async (c) => {
  const sql = createDbClient(c.env);
  let body: { usdToTomanRate: number; starsToUsdRate: number; referralBonusUsd: number };
  try {
    body = await sharedTtlCache.getOrLoad(RATE_CACHE_KEY, RATE_CACHE_TTL_MS, async () => {
      const [row] = await sql<
        { usd_to_toman_rate: string; stars_to_usd_rate: string; referral_bonus_usd: string }[]
      >`
        select usd_to_toman_rate, stars_to_usd_rate, referral_bonus_usd from platform_settings where id = true
        -- cache-bust: now()
      `;
      if (!row) throw new Error("settings_not_seeded");
      return {
        usdToTomanRate: Number(row.usd_to_toman_rate),
        starsToUsdRate: Number(row.stars_to_usd_rate),
        referralBonusUsd: Number(row.referral_bonus_usd),
      };
    });
  } catch (err) {
    if (err instanceof Error && err.message === "settings_not_seeded") {
      return c.json({ error: "settings_not_seeded" }, 500);
    }
    throw err;
  }
  c.header("Cache-Control", PRIVATE_SHORT_CACHE_CONTROL);
  return c.json(body);
});
