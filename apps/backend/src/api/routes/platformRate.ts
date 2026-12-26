import { Hono } from "hono";
import type { Env } from "@/lib/env";
import { createDbClient } from "@/lib/db/client";
import { requireAuth } from "@/api/middleware/auth";

export const platformRateRoute = new Hono<{ Bindings: Env }>();

// Miniapp-facing (requireAuth, not requireAdminAuth) read of the single admin-editable
// USD->toman rate. Deliberately a separate, narrower query from adminSettings.ts's
// loadSettingsWithUpdaterName -- that one joins admins for the admin Settings screen's
// "updated by" display and returns platform fields (default ticket price/margin) the miniapp
// has no business reading. This route exists so App.tsx/ItemDetail.tsx/Wallet.tsx stop each
// hardcoding their own copy of the rate (see plan.md backlog) and instead all read the one
// admin-set value the Admin Settings screen writes to platform_settings.
platformRateRoute.get("/", requireAuth("read"), async (c) => {
  const sql = createDbClient(c.env);

  // NOTE: Hyperdrive caches read-only SELECT queries by default and does not invalidate on
  // writes elsewhere (e.g. an admin saving a new rate via PUT /admin/settings). Referencing
  // now() in a comment forces Hyperdrive to treat this query as uncacheable, same pattern as
  // adminSettings.ts/outcome.ts. Do not remove as dead code.
  const [row] = await sql<{ usd_to_toman_rate: string; stars_to_usd_rate: string; referral_bonus_usd: string }[]>`
    select usd_to_toman_rate, stars_to_usd_rate, referral_bonus_usd from platform_settings where id = true
    -- cache-bust: now()
  `;

  if (!row) return c.json({ error: "settings_not_seeded" }, 500);
  return c.json({ usdToTomanRate: Number(row.usd_to_toman_rate), starsToUsdRate: Number(row.stars_to_usd_rate), referralBonusUsd: Number(row.referral_bonus_usd) });
});
