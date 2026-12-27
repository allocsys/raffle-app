import { Hono } from "hono";
import type { Env } from "@/lib/env";
import { createDbClient } from "@/lib/db/client";
import type { PlatformSettingsRow } from "@/lib/db/types";
import { requireAdminAuth } from "@/api/middleware/adminAuth";
import { parseJsonBody } from "@/lib/http";
import { writeAdminAudit } from "@/lib/audit";
import { invalidateSettingsDisplayCache } from "@/lib/displayCache";
import {
  parsePaymentConfigUpdate,
  paymentConfigFromRow,
  toPaymentConfigResponse,
  type PaymentConfig,
} from "@/lib/gapfill";

export const adminSettingsRoute = new Hono<{ Bindings: Env }>();

// Item 14: any successful settings/payment-config write invalidates the
// display rate + payment-config caches immediately (TTL is only the
// backstop). Money transactions never read those caches.
adminSettingsRoute.use("*", async (c, next) => {
  await next();
  if (c.req.method !== "GET" && c.res.status < 400) invalidateSettingsDisplayCache();
});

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
    ...toPaymentConfigResponse(paymentConfigFromRow(row)),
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
  // Optional payment/support config fields ride along with the settings save when
  // the admin UI sends them; the dedicated PUT /payment-config does partial updates.
  let paymentConfig: PaymentConfig | null = null;
  let paymentConfigChanged: string[] = [];
  const configKeys = ["paymentInstructions", "supportUrl", "supportUsername", "supportTelegramUsername", "termsUrl"];
  if (configKeys.some((k) => body[k] !== undefined)) {
    const current = await loadSettingsWithUpdaterName(sql);
    if (!current) return c.json({ error: "settings_not_seeded" }, 500);
    const subset: Record<string, unknown> = {};
    for (const k of configKeys) if (body[k] !== undefined) subset[k] = body[k];
    const parsed = parsePaymentConfigUpdate(subset, paymentConfigFromRow(current));
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    paymentConfig = parsed.value;
    paymentConfigChanged = parsed.changedFields;
  }
  await sql.begin(async (tx) => {
    await tx`
      update platform_settings
      set usd_to_toman_rate = ${usdToTomanRate},
          default_ticket_price_usd = ${defaultTicketPriceUsd},
          default_margin_pct = ${defaultMarginPct / FRACTION_TO_PERCENT},
          stars_to_usd_rate = ${starsToUsdRate},
          referral_bonus_usd = coalesce(${referralBonusUsd}, referral_bonus_usd),
          payment_instructions = coalesce(${paymentConfig ? tx.json(JSON.parse(JSON.stringify(paymentConfig.paymentInstructions))) : null}::jsonb, payment_instructions),
          support_url = case when ${paymentConfig !== null} then ${paymentConfig?.supportUrl ?? null} else support_url end,
          support_username = case when ${paymentConfig !== null} then ${paymentConfig?.supportUsername ?? null} else support_username end,
          terms_url = case when ${paymentConfig !== null} then ${paymentConfig?.termsUrl ?? null} else terms_url end,
          updated_by = ${admin.sub},
          updated_at = now()
      where id = true
    `;
    await writeAdminAudit(tx, {
      adminId: admin.sub,
      action: "settings.update",
      entityType: "platform_settings",
      metadata: { usdToTomanRate, defaultTicketPriceUsd, defaultMarginPct, starsToUsdRate, referralBonusUsd, paymentConfigChanged },
    });
  });

  const row = await loadSettingsWithUpdaterName(sql);
  if (!row) return c.json({ error: "settings_not_seeded" }, 500);
  return c.json({ settings: toSettingsResponse(row) });
});

// GET /api/admin/settings/payment-config (also /admin/settings/payment-config)
// -> same shape as the public GET /api/settings/payment-config.
adminSettingsRoute.get("/payment-config", requireAdminAuth(), async (c) => {
  const sql = createDbClient(c.env);
  const row = await loadSettingsWithUpdaterName(sql);
  if (!row) return c.json({ error: "settings_not_seeded" }, 500);
  return c.json(toPaymentConfigResponse(paymentConfigFromRow(row)));
});

// PUT /api/admin/settings/payment-config — partial update:
// { paymentInstructions?: {bank_transfer|crypto|crypto_usdt|crypto_bnb|irr|other
//     (aliases bank/usdt/bnb/rial/toman accepted): string|null},
//   supportUrl?: https-url|null, supportUsername?: telegram-username|null,
//   termsUrl?: https-url|null }
// Empty string/null clears. Instructions capped at 2000 chars per method.
// Audit-logged (changed field names only, not the instruction text itself).
adminSettingsRoute.put("/payment-config", requireAdminAuth(), async (c) => {
  const body = await parseJsonBody<Record<string, unknown>>(c.req);
  if (!body) return c.json({ error: "invalid_json" }, 400);
  const sql = createDbClient(c.env);
  const admin = c.var.admin;
  const current = await loadSettingsWithUpdaterName(sql);
  if (!current) return c.json({ error: "settings_not_seeded" }, 500);
  const parsed = parsePaymentConfigUpdate(body, paymentConfigFromRow(current));
  if (!parsed.ok) return c.json({ error: parsed.error }, 400);
  const config = parsed.value;
  await sql.begin(async (tx) => {
    await tx`
      update platform_settings
      set payment_instructions = ${tx.json(JSON.parse(JSON.stringify(config.paymentInstructions)))},
          support_url = ${config.supportUrl},
          support_username = ${config.supportUsername},
          terms_url = ${config.termsUrl},
          updated_by = ${admin.sub},
          updated_at = now()
      where id = true
    `;
    await writeAdminAudit(tx, {
      adminId: admin.sub,
      action: "settings.payment_config_update",
      entityType: "platform_settings",
      metadata: { changedFields: parsed.changedFields },
    });
  });
  return c.json(toPaymentConfigResponse(config));
});
