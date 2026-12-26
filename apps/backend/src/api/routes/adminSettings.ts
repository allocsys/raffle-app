import { Hono } from "hono";
import type { Env } from "@/lib/env";
import { createDbClient } from "@/lib/db/client";
import type { PlatformSettingsRow } from "@/lib/db/types";
import { requireAdminAuth } from "@/api/middleware/adminAuth";
import { parseJsonBody } from "@/lib/http";
import { writeAdminAudit } from "@/lib/audit";

export const adminSettingsRoute = new Hono<{ Bindings: Env }>();

// Unit note: default_margin_pct is stored as a fraction in Postgres (numeric(5,4), e.g. 0.15 --
// same convention as items.margin_pct, migrations/0001_init.sql) but the admin panel's UI and
// mock data (apps/admin/src/lib/mockData.ts's MOCK_SETTINGS.defaultMarginPct) use a whole
// percent (e.g. 15). Converting at this route boundary keeps that DB-internal fraction from
// leaking into the frontend contract.
const FRACTION_TO_PERCENT = 100;

// Row is seeded once by migrations/0004_platform_settings_updated_by.sql, so this select should
// always find exactly one -- there is no "create if missing" path here by design (the
// `id boolean primary key default true check (id)` shape only ever allows a single row anyway).
async function loadSettingsWithUpdaterName(sql: ReturnType<typeof createDbClient>) {
  // NOTE: this query must ALWAYS reflect the most recent write -- it's read right after a PUT
  // updates the same row, and the admin Settings screen depends on that being fresh, not a
  // ~60s-old cached copy. Hyperdrive caches read-only queries by default and, critically, does
  // NOT invalidate that cache when a write happens elsewhere -- so without the comment below,
  // this exact query text getting cached (e.g. by the GET route loading the screen) would then
  // serve stale pre-write data to a PUT's read-back, or to a refresh shortly after saving. Per
  // Cloudflare's Hyperdrive docs, referencing a STABLE/VOLATILE function's name anywhere in the
  // query text -- including inside a comment -- makes Hyperdrive classify the whole query as
  // uncacheable. `now()` below is DELIBERATE and load-bearing: it does nothing functionally
  // (it's a comment, never executed), it exists purely to defeat caching for this query. Do not
  // remove it as "dead code" -- see git history (fixed a real "settings revert after save" bug).
  const [row] = await sql<(PlatformSettingsRow & { updated_by_username: string | null })[]>`
    select s.*, a.username as updated_by_username
    from platform_settings s
    left join admins a on a.id = s.updated_by
    where s.id = true
    -- cache-bust: now() -- forces Hyperdrive to treat this query as uncacheable, see note above
  `;
  return row;
}

function toSettingsResponse(row: PlatformSettingsRow & { updated_by_username: string | null }) {
  return {
    usdToTomanRate: Number(row.usd_to_toman_rate),
    defaultTicketPriceUsd: Number(row.default_ticket_price_usd),
    defaultMarginPct: Number(row.default_margin_pct) * FRACTION_TO_PERCENT,
    starsToUsdRate: Number(row.stars_to_usd_rate),
    referralBonusUsd: Number(row.referral_bonus_usd),
    updatedBy: row.updated_by_username, // null until the first real admin saves a change
    updatedAt: row.updated_at.toISOString(),
  };
}

adminSettingsRoute.get("/", requireAdminAuth(), async (c) => {
  const sql = createDbClient(c.env);
  const row = await loadSettingsWithUpdaterName(sql);
  // Should be unreachable outside a broken/rolled-back migration, but fail loudly rather than
  // let the frontend crash on a null settings object if it ever is.
  if (!row) return c.json({ error: "settings_not_seeded" }, 500);
  return c.json({ settings: toSettingsResponse(row) });
});

adminSettingsRoute.put("/", requireAdminAuth(), async (c) => {
  const body = await parseJsonBody<Record<string, unknown>>(c.req);
  if (!body) return c.json({ error: "invalid_json" }, 400);
  const usdToTomanRate = Number(body.usdToTomanRate);
  const defaultTicketPriceUsd = Number(body.defaultTicketPriceUsd);
  const defaultMarginPct = Number(body.defaultMarginPct);
  const starsToUsdRate = Number(body.starsToUsdRate);
  // Optional for backward compatibility with the existing admin UI payload.
  const referralBonusUsd =
    body.referralBonusUsd === undefined ? null : Number(body.referralBonusUsd);

  if (!Number.isFinite(usdToTomanRate) || usdToTomanRate <= 0 || usdToTomanRate > 100_000_000) {
    return c.json({ error: "invalid_rate", message: "Exchange rate must be a positive number." }, 400);
  }
  if (!Number.isFinite(defaultTicketPriceUsd) || defaultTicketPriceUsd < 0.01 || defaultTicketPriceUsd > 10_000) {
    return c.json({ error: "invalid_ticket_price", message: "Default ticket price must be between $0.01 and $10,000." }, 400);
  }
  if (!Number.isFinite(defaultMarginPct) || defaultMarginPct < 0 || defaultMarginPct > 200) {
    return c.json({ error: "invalid_margin", message: "Default margin must be between 0% and 200%." }, 400);
  }
  if (!Number.isFinite(starsToUsdRate) || starsToUsdRate <= 0 || starsToUsdRate > 1) {
    return c.json({ error: "invalid_stars_rate", message: "Stars-to-USD rate must be between 0 and 1." }, 400);
  }
  if (referralBonusUsd !== null && (!Number.isFinite(referralBonusUsd) || referralBonusUsd < 0 || referralBonusUsd > 1000)) {
    return c.json({ error: "invalid_referral_bonus", message: "Referral bonus must be between $0 and $1,000." }, 400);
  }

  const sql = createDbClient(c.env);
  const admin = c.var.admin;
  await sql.begin(async (tx) => {
    await tx`
      update platform_settings
      set usd_to_toman_rate = ${usdToTomanRate},
          default_ticket_price_usd = ${defaultTicketPriceUsd},
          default_margin_pct = ${defaultMarginPct / FRACTION_TO_PERCENT},
          stars_to_usd_rate = ${starsToUsdRate},
          referral_bonus_usd = coalesce(${referralBonusUsd}, referral_bonus_usd),
          updated_by = ${admin.sub},
          updated_at = now()
      where id = true
    `;
    await writeAdminAudit(tx, {
      adminId: admin.sub,
      action: "settings.update",
      entityType: "platform_settings",
      metadata: { usdToTomanRate, defaultTicketPriceUsd, defaultMarginPct, starsToUsdRate, referralBonusUsd },
    });
  });

  const row = await loadSettingsWithUpdaterName(sql);
  if (!row) return c.json({ error: "settings_not_seeded" }, 500);
  return c.json({ settings: toSettingsResponse(row) });
});
