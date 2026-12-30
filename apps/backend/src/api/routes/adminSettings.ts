import { ticketPriceFrom } from "@/lib/ticketPrice";
import { Hono } from "hono";
import type postgres from "postgres";
import type { AppEnv } from "@/lib/appEnv";
import { db, type DbClient } from "@/lib/db/client";
import type { PlatformSettingsRow } from "@/lib/db/types";
import { platformSettingsColumns } from "@/lib/db/columns";
import { requireAdminAuth } from "@/api/middleware/adminAuth";
import { parseSchemaBody } from "@/lib/schema";
import { actorAdminId, auditActor, writeAdminAudit } from "@/lib/audit";
import { invalidateSettingsDisplayCache } from "@/lib/displayCache";
import { sponsorEconomicsFromSettings } from "@/lib/campaigns";
import { referralSettingsFromRow } from "@/lib/economics";
import type { SponsorEconomicsSettings } from "@/lib/sponsor";
import {
  parsePaymentConfigUpdate,
  paymentConfigFromRow,
  toPaymentConfigResponse,
  type PaymentConfig,
} from "@/lib/gapfill";
import {
  PLATFORM_CHANNEL,
  loadPlatformChannelEnabled,
  recordPlatformChannelToggle,
} from "../../queues/channelPosts";

export const adminSettingsRoute = new Hono<AppEnv>();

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
async function loadSettingsWithUpdaterName(sql: DbClient) {
  // Must reflect the most recent write (read right after a PUT). Direct
  // Postgres on Render — no query cache — so a plain select is fresh.
  const [row] = await sql<(PlatformSettingsRow & { updated_by_username: string | null })[]>`
    select ${platformSettingsColumns(sql, "s")}, a.username as updated_by_username
    from platform_settings s
    left join admins a on a.id = s.updated_by
    where s.id = true
  `;
  return row;
}

function toSettingsResponse(row: PlatformSettingsRow & { updated_by_username: string | null }) {
  return {
    usdToTomanRate: Number(row.usd_to_toman_rate),
    // Read-only in effect: derived from the fixed toman price.
    defaultTicketPriceUsd:
      Number(row.ticket_price_toman) > 0
        ? ticketPriceFrom({
            ticket_price_toman: row.ticket_price_toman,
            usd_to_toman_rate: row.usd_to_toman_rate,
          }).usd
        : Number(row.default_ticket_price_usd),
    defaultMarginPct: Number(row.default_margin_pct) * FRACTION_TO_PERCENT,
    starsToUsdRate: Number(row.stars_to_usd_rate),
    referralBonusUsd: Number(row.referral_bonus_usd),
    minDepositUsd: Number(row.min_deposit_usd),
    minDepositToman: Number(row.min_deposit_toman),
    referralTiers: (() => {
      const e = referralSettingsFromRow(row as unknown as Record<string, unknown>);
      return {
        bronzeMinActiveBuyers: e.bronzeMinActiveBuyers,
        silverMinActiveBuyers: e.silverMinActiveBuyers,
        goldMinActiveBuyers: e.goldMinActiveBuyers,
        bronzeBps: e.bronzeBps,
        silverBps: e.silverBps,
        goldBps: e.goldBps,
      };
    })(),
    bundleDiscounts: (() => {
      const e = referralSettingsFromRow(row as unknown as Record<string, unknown>);
      return {
        bundle5DiscountBps: e.bundle5DiscountBps,
        bundle10DiscountBps: e.bundle10DiscountBps,
      };
    })(),
    sponsorEconomics: sponsorEconomicsFromSettings(row),
    ...toPaymentConfigResponse(paymentConfigFromRow(row)),
    usdRateAuto: row.usd_rate_auto,
    usdRateSyncedAt: row.usd_rate_synced_at?.toISOString() ?? null,
    updatedBy: row.updated_by_username, // null until the first real admin saves a change
    updatedAt: row.updated_at.toISOString(),
  };
}

adminSettingsRoute.get("/", requireAdminAuth(), async (c) => {
  const sql = db(c);
  const row = await loadSettingsWithUpdaterName(sql);
  // Should be unreachable outside a broken/rolled-back migration, but fail loudly rather than
  // let the frontend crash on a null settings object if it ever is.
  if (!row) return c.json({ error: "settings_not_seeded" }, 500);
  return c.json({ settings: toSettingsResponse(row) });
});

adminSettingsRoute.put("/", requireAdminAuth(), async (c) => {
  const parsedBody = await parseSchemaBody(c.req, {
    usdToTomanRate: { type: "number", error: "invalid_rate" },
    usdRateAuto: { type: "boolean", error: "invalid_rate" },
    defaultTicketPriceUsd: { type: "number", error: "invalid_ticket_price" },
    defaultMarginPct: { type: "number", error: "invalid_margin" },
    starsToUsdRate: { type: "number", error: "invalid_stars_rate" },
    minDepositUsd: { type: "number", nullable: true, error: "invalid_min_deposit" },
    minDepositToman: { type: "number", nullable: true, error: "invalid_min_deposit_toman" },
    referralBonusUsd: {
      type: "number",
      nullable: true,
      error: "invalid_referral_bonus",
    },
    paymentInstructions: {
      type: "object",
      error: "invalid_payment_instructions",
    },
    supportUrl: {
      type: "string",
      nullable: true,
      error: "invalid_support_url",
    },
    supportUsername: {
      type: "string",
      nullable: true,
      error: "invalid_support_username",
    },
    supportTelegramUsername: {
      type: "string",
      nullable: true,
      error: "invalid_support_username",
    },
    termsUrl: { type: "string", nullable: true, error: "invalid_terms_url" },
    sponsorEconomics: { type: "object", error: "invalid_sponsor_economics" },
    referralTiers: { type: "object", error: "invalid_referral_tiers" },
    bundleDiscounts: { type: "object", error: "invalid_bundle_discounts" },
  });
  if (!parsedBody.ok) return c.json({ error: parsedBody.error, field: parsedBody.field }, 400);
  const body = parsedBody.body;
  const num = (v: unknown) => (typeof v === "number" ? v : NaN);
  const usdToTomanRate = num(body.usdToTomanRate);
  // Absent keeps the stored mode. While auto is on, the submitted rate is
  // ignored so a stale form can't overwrite the synced one.
  const usdRateAuto = typeof body.usdRateAuto === "boolean" ? body.usdRateAuto : null;
  const defaultTicketPriceUsd = num(body.defaultTicketPriceUsd);
  const defaultMarginPct = num(body.defaultMarginPct);
  const starsToUsdRate = num(body.starsToUsdRate);
  // Optional for backward compatibility with the existing admin UI payload;
  // absent/null keeps the stored value (coalesce in the UPDATE below).
  const referralBonusUsd =
    body.referralBonusUsd === undefined || body.referralBonusUsd === null
      ? null
      : num(body.referralBonusUsd);

  if (!Number.isFinite(usdToTomanRate) || usdToTomanRate <= 0 || usdToTomanRate > 100_000_000) {
    return c.json(
      {
        error: "invalid_rate",
        message: "Exchange rate must be a positive number.",
      },
      400,
    );
  }
  if (
    !Number.isFinite(defaultTicketPriceUsd) ||
    defaultTicketPriceUsd < 0.01 ||
    defaultTicketPriceUsd > 10_000
  ) {
    return c.json(
      {
        error: "invalid_ticket_price",
        message: "Default ticket price must be between $0.01 and $10,000.",
      },
      400,
    );
  }
  if (!Number.isFinite(defaultMarginPct) || defaultMarginPct < 0 || defaultMarginPct > 200) {
    return c.json(
      {
        error: "invalid_margin",
        message: "Default margin must be between 0% and 200%.",
      },
      400,
    );
  }
  if (!Number.isFinite(starsToUsdRate) || starsToUsdRate <= 0 || starsToUsdRate > 1) {
    return c.json(
      {
        error: "invalid_stars_rate",
        message: "Stars-to-USD rate must be between 0 and 1.",
      },
      400,
    );
  }
  if (
    referralBonusUsd !== null &&
    (!Number.isFinite(referralBonusUsd) || referralBonusUsd < 0 || referralBonusUsd > 1000)
  ) {
    return c.json(
      {
        error: "invalid_referral_bonus",
        message: "Referral bonus must be between $0 and $1,000.",
      },
      400,
    );
  }

  // Absent/null keeps the stored value.
  const minDepositUsd =
    body.minDepositUsd === undefined || body.minDepositUsd === null
      ? null
      : num(body.minDepositUsd);
  if (
    minDepositUsd !== null &&
    (!Number.isFinite(minDepositUsd) || minDepositUsd < 0.1 || minDepositUsd > 1000)
  ) {
    return c.json(
      {
        error: "invalid_min_deposit",
        message: "Minimum deposit must be between $0.10 and $1,000.",
      },
      400,
    );
  }

  const minDepositToman =
    body.minDepositToman === undefined || body.minDepositToman === null
      ? null
      : num(body.minDepositToman);
  if (
    minDepositToman !== null &&
    (!Number.isInteger(minDepositToman) ||
      minDepositToman < 10_000 ||
      minDepositToman > 100_000_000)
  ) {
    return c.json(
      {
        error: "invalid_min_deposit_toman",
        message: "Toman minimum must be between 10,000 and 100,000,000.",
      },
      400,
    );
  }

  const sql = db(c);
  // Optional payment/support config fields ride along with the settings save when
  // the admin UI sends them; the dedicated PUT /payment-config does partial updates.
  let paymentConfig: PaymentConfig | null = null;
  let paymentConfigChanged: string[] = [];
  const configKeys = [
    "paymentInstructions",
    "supportUrl",
    "supportUsername",
    "supportTelegramUsername",
    "termsUrl",
  ];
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
  let sponsorEconomics: SponsorEconomicsSettings | null = null;
  if (body.sponsorEconomics !== undefined) {
    const current = await loadSettingsWithUpdaterName(sql);
    if (!current) return c.json({ error: "settings_not_seeded" }, 500);
    const parsed = parseSponsorEconomicsUpdate(
      body.sponsorEconomics as Record<string, unknown>,
      sponsorEconomicsFromSettings(current),
    );
    if (!parsed.ok) return c.json({ error: "invalid_sponsor_economics" }, 400);
    sponsorEconomics = parsed.value;
  }
  // E5/E6 settings: partial objects, future purchases only (credits snapshot bps).
  let e5e6Update: ReturnType<typeof referralSettingsFromRow> | null = null;
  if (body.referralTiers !== undefined || body.bundleDiscounts !== undefined) {
    const current = await loadSettingsWithUpdaterName(sql);
    if (!current) return c.json({ error: "settings_not_seeded" }, 500);
    const cur = referralSettingsFromRow(current as unknown as Record<string, unknown>);
    const merged = {
      ...cur,
      ...((body.referralTiers as object) ?? {}),
      ...((body.bundleDiscounts as object) ?? {}),
    } as typeof cur;
    const ints = Object.values(merged).every((v) => Number.isInteger(v));
    const valid =
      ints &&
      merged.bronzeMinActiveBuyers >= 1 &&
      merged.silverMinActiveBuyers > merged.bronzeMinActiveBuyers &&
      merged.goldMinActiveBuyers > merged.silverMinActiveBuyers &&
      merged.goldMinActiveBuyers <= 100000 &&
      [merged.bronzeBps, merged.silverBps, merged.goldBps].every((v) => v >= 0 && v <= 2000) &&
      merged.bronzeBps <= merged.silverBps &&
      merged.silverBps <= merged.goldBps &&
      [merged.bundle5DiscountBps, merged.bundle10DiscountBps].every((v) => v >= 0 && v <= 5000);
    if (!valid) return c.json({ error: "invalid_referral_tiers" }, 400);
    e5e6Update = merged;
  }
  await sql.begin(async (tx) => {
    if (e5e6Update)
      await tx`
      update platform_settings set
        referral_tier_bronze_min = ${e5e6Update.bronzeMinActiveBuyers},
        referral_tier_silver_min = ${e5e6Update.silverMinActiveBuyers},
        referral_tier_gold_min = ${e5e6Update.goldMinActiveBuyers},
        referral_tier_bronze_bps = ${e5e6Update.bronzeBps},
        referral_tier_silver_bps = ${e5e6Update.silverBps},
        referral_tier_gold_bps = ${e5e6Update.goldBps},
        bundle5_discount_bps = ${e5e6Update.bundle5DiscountBps},
        bundle10_discount_bps = ${e5e6Update.bundle10DiscountBps}
      where id = true`;
    await tx`
      update platform_settings
      set usd_to_toman_rate = case when coalesce(${usdRateAuto}::boolean, usd_rate_auto)
            then usd_to_toman_rate else ${usdToTomanRate}::numeric end,
          usd_rate_auto = coalesce(${usdRateAuto}::boolean, usd_rate_auto),
          default_ticket_price_usd = ${defaultTicketPriceUsd},
          default_margin_pct = ${defaultMarginPct / FRACTION_TO_PERCENT},
          stars_to_usd_rate = ${starsToUsdRate},
          referral_bonus_usd = coalesce(${referralBonusUsd}, referral_bonus_usd),
          min_deposit_usd = coalesce(${minDepositUsd}, min_deposit_usd),
          min_deposit_toman = coalesce(${minDepositToman}, min_deposit_toman),
          payment_instructions = coalesce(${paymentConfig ? tx.json(JSON.parse(JSON.stringify(paymentConfig.paymentInstructions))) : null}::jsonb, payment_instructions),
          support_url = case when ${paymentConfig !== null} then ${paymentConfig?.supportUrl ?? null} else support_url end,
          support_username = case when ${paymentConfig !== null} then ${paymentConfig?.supportUsername ?? null} else support_username end,
          terms_url = case when ${paymentConfig !== null} then ${paymentConfig?.termsUrl ?? null} else terms_url end,
          updated_by = ${actorAdminId(c.var.principal)},
          updated_at = now()
      where id = true
    `;
    if (sponsorEconomics)
      await applySponsorEconomics(tx, sponsorEconomics, actorAdminId(c.var.principal));
    await writeAdminAudit(tx, {
      ...auditActor(c.var.principal),
      action: "settings.update",
      entityType: "platform_settings",
      metadata: {
        usdToTomanRate,
        usdRateAuto,
        defaultTicketPriceUsd,
        defaultMarginPct,
        starsToUsdRate,
        referralBonusUsd,
        minDepositUsd,
        minDepositToman,
        e5e6Update,
        paymentConfigChanged,
      },
    });
  });

  const row = await loadSettingsWithUpdaterName(sql);
  if (!row) return c.json({ error: "settings_not_seeded" }, 500);
  return c.json({ settings: toSettingsResponse(row) });
});

// GET /api/admin/settings/payment-config (also /admin/settings/payment-config)
// -> same shape as the public GET /api/settings/payment-config.
adminSettingsRoute.get("/payment-config", requireAdminAuth(), async (c) => {
  const sql = db(c);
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
  const parsedBody = await parseSchemaBody(c.req, {
    paymentInstructions: {
      type: "object",
      error: "invalid_payment_instructions",
    },
    supportUrl: {
      type: "string",
      nullable: true,
      error: "invalid_support_url",
    },
    supportUsername: {
      type: "string",
      nullable: true,
      error: "invalid_support_username",
    },
    supportTelegramUsername: {
      type: "string",
      nullable: true,
      error: "invalid_support_username",
    },
    termsUrl: { type: "string", nullable: true, error: "invalid_terms_url" },
  });
  if (!parsedBody.ok) return c.json({ error: parsedBody.error, field: parsedBody.field }, 400);
  const body = parsedBody.body;
  const sql = db(c);
  const current = await loadSettingsWithUpdaterName(sql);
  if (!current) return c.json({ error: "settings_not_seeded" }, 500);
  const parsed = parsePaymentConfigUpdate(body, paymentConfigFromRow(current));
  if (!parsed.ok) return c.json({ error: parsed.error }, 400);
  const config = parsed.value;
  // E5/E6 settings: partial objects, future purchases only (credits snapshot bps).
  let e5e6Update: ReturnType<typeof referralSettingsFromRow> | null = null;
  if (body.referralTiers !== undefined || body.bundleDiscounts !== undefined) {
    const current = await loadSettingsWithUpdaterName(sql);
    if (!current) return c.json({ error: "settings_not_seeded" }, 500);
    const cur = referralSettingsFromRow(current as unknown as Record<string, unknown>);
    const merged = {
      ...cur,
      ...((body.referralTiers as object) ?? {}),
      ...((body.bundleDiscounts as object) ?? {}),
    } as typeof cur;
    const ints = Object.values(merged).every((v) => Number.isInteger(v));
    const valid =
      ints &&
      merged.bronzeMinActiveBuyers >= 1 &&
      merged.silverMinActiveBuyers > merged.bronzeMinActiveBuyers &&
      merged.goldMinActiveBuyers > merged.silverMinActiveBuyers &&
      merged.goldMinActiveBuyers <= 100000 &&
      [merged.bronzeBps, merged.silverBps, merged.goldBps].every((v) => v >= 0 && v <= 2000) &&
      merged.bronzeBps <= merged.silverBps &&
      merged.silverBps <= merged.goldBps &&
      [merged.bundle5DiscountBps, merged.bundle10DiscountBps].every((v) => v >= 0 && v <= 5000);
    if (!valid) return c.json({ error: "invalid_referral_tiers" }, 400);
    e5e6Update = merged;
  }
  await sql.begin(async (tx) => {
    if (e5e6Update)
      await tx`
      update platform_settings set
        referral_tier_bronze_min = ${e5e6Update.bronzeMinActiveBuyers},
        referral_tier_silver_min = ${e5e6Update.silverMinActiveBuyers},
        referral_tier_gold_min = ${e5e6Update.goldMinActiveBuyers},
        referral_tier_bronze_bps = ${e5e6Update.bronzeBps},
        referral_tier_silver_bps = ${e5e6Update.silverBps},
        referral_tier_gold_bps = ${e5e6Update.goldBps},
        bundle5_discount_bps = ${e5e6Update.bundle5DiscountBps},
        bundle10_discount_bps = ${e5e6Update.bundle10DiscountBps}
      where id = true`;
    await tx`
      update platform_settings
      set payment_instructions = ${tx.json(JSON.parse(JSON.stringify(config.paymentInstructions)))},
          support_url = ${config.supportUrl},
          support_username = ${config.supportUsername},
          terms_url = ${config.termsUrl},
          updated_by = ${actorAdminId(c.var.principal)},
          updated_at = now()
      where id = true
    `;
    await writeAdminAudit(tx, {
      ...auditActor(c.var.principal),
      action: "settings.payment_config_update",
      entityType: "platform_settings",
      metadata: { changedFields: parsed.changedFields },
    });
  });
  return c.json(toPaymentConfigResponse(config));
});

// ---------- Raffle Hub sponsor economics (P1) ----------
// GET/PUT /api/admin/settings/sponsor-economics (also /admin/settings/...)
// Partial update; omitted fields keep stored values. Bounds keep the
// economics sane and quote math exact (whole-percent margin, bps share).
const SPONSOR_ECONOMICS_FIELDS = [
  "marginPct",
  "shareBps",
  "minPrizeUsd",
  "maxPrizeUsd",
  "newSponsorMaxPrizeUsd",
  "newSponsorWeeklyCap",
  "weeklyCap",
  "minDurationDays",
  "maxDurationDays",
  "escrowExpiryHours",
  "listingFeeUsd",
] as const;

export function parseSponsorEconomicsUpdate(
  body: Record<string, unknown>,
  current: SponsorEconomicsSettings,
): { ok: true; value: SponsorEconomicsSettings; changedFields: string[] } | { ok: false } {
  const value = { ...current };
  const changedFields: string[] = [];
  for (const [key, raw] of Object.entries(body)) {
    if (!(SPONSOR_ECONOMICS_FIELDS as readonly string[]).includes(key)) return { ok: false };
    if (typeof raw !== "number" || !Number.isFinite(raw)) return { ok: false };
    (value as Record<string, number>)[key] = raw;
    changedFields.push(key);
  }
  const centsExact = (n: number) => Math.abs(n * 100 - Math.round(n * 100)) <= 1e-4;
  const valid =
    Number.isInteger(value.marginPct) &&
    value.marginPct >= 0 &&
    value.marginPct <= 200 &&
    Number.isInteger(value.shareBps) &&
    value.shareBps >= 0 &&
    value.shareBps <= 10_000 &&
    centsExact(value.minPrizeUsd) &&
    value.minPrizeUsd > 0 &&
    centsExact(value.maxPrizeUsd) &&
    value.maxPrizeUsd >= value.minPrizeUsd &&
    value.maxPrizeUsd <= 1_000_000 &&
    centsExact(value.newSponsorMaxPrizeUsd) &&
    value.newSponsorMaxPrizeUsd >= value.minPrizeUsd &&
    value.newSponsorMaxPrizeUsd <= value.maxPrizeUsd &&
    Number.isInteger(value.newSponsorWeeklyCap) &&
    value.newSponsorWeeklyCap >= 0 &&
    value.newSponsorWeeklyCap <= 100 &&
    Number.isInteger(value.weeklyCap) &&
    value.weeklyCap >= value.newSponsorWeeklyCap &&
    value.weeklyCap <= 100 &&
    Number.isInteger(value.minDurationDays) &&
    value.minDurationDays >= 1 &&
    Number.isInteger(value.maxDurationDays) &&
    value.maxDurationDays >= value.minDurationDays &&
    value.maxDurationDays <= 365 &&
    Number.isInteger(value.escrowExpiryHours) &&
    value.escrowExpiryHours >= 1 &&
    value.escrowExpiryHours <= 24 * 30 &&
    centsExact(value.listingFeeUsd) &&
    value.listingFeeUsd >= 0 &&
    value.listingFeeUsd <= value.minPrizeUsd;
  return valid ? { ok: true, value, changedFields } : { ok: false };
}

async function applySponsorEconomics(
  tx: postgres.TransactionSql,
  economics: SponsorEconomicsSettings,
  adminId: string | null,
): Promise<void> {
  await tx`
    update platform_settings set
      sponsor_margin_pct = ${economics.marginPct / FRACTION_TO_PERCENT},
      sponsor_share_bps = ${economics.shareBps},
      sponsor_min_prize_usd = ${economics.minPrizeUsd},
      sponsor_max_prize_usd = ${economics.maxPrizeUsd},
      sponsor_new_max_prize_usd = ${economics.newSponsorMaxPrizeUsd},
      sponsor_new_weekly_cap = ${economics.newSponsorWeeklyCap},
      sponsor_weekly_cap = ${economics.weeklyCap},
      sponsor_min_duration_days = ${economics.minDurationDays},
      sponsor_max_duration_days = ${economics.maxDurationDays},
      sponsor_escrow_expiry_hours = ${economics.escrowExpiryHours},
      sponsor_listing_fee_usd = ${economics.listingFeeUsd},
      updated_by = ${adminId}, updated_at = now()
    where id = true
  `;
}

adminSettingsRoute.get("/sponsor-economics", requireAdminAuth(), async (c) => {
  const sql = db(c);
  const row = await loadSettingsWithUpdaterName(sql);
  if (!row) return c.json({ error: "settings_not_seeded" }, 500);
  return c.json({ sponsorEconomics: sponsorEconomicsFromSettings(row) });
});

adminSettingsRoute.put("/sponsor-economics", requireAdminAuth(), async (c) => {
  const parsedBody = await parseSchemaBody(c.req, {
    marginPct: { type: "number", error: "invalid_sponsor_economics" },
    shareBps: { type: "integer", error: "invalid_sponsor_economics" },
    minPrizeUsd: { type: "number", error: "invalid_sponsor_economics" },
    maxPrizeUsd: { type: "number", error: "invalid_sponsor_economics" },
    newSponsorMaxPrizeUsd: {
      type: "number",
      error: "invalid_sponsor_economics",
    },
    newSponsorWeeklyCap: {
      type: "integer",
      error: "invalid_sponsor_economics",
    },
    weeklyCap: { type: "integer", error: "invalid_sponsor_economics" },
    minDurationDays: { type: "integer", error: "invalid_sponsor_economics" },
    maxDurationDays: { type: "integer", error: "invalid_sponsor_economics" },
    escrowExpiryHours: { type: "integer", error: "invalid_sponsor_economics" },
    listingFeeUsd: { type: "number", error: "invalid_sponsor_economics" },
  });
  if (!parsedBody.ok) return c.json({ error: parsedBody.error, field: parsedBody.field }, 400);
  const sql = db(c);
  const current = await loadSettingsWithUpdaterName(sql);
  if (!current) return c.json({ error: "settings_not_seeded" }, 500);
  const parsed = parseSponsorEconomicsUpdate(
    parsedBody.body,
    sponsorEconomicsFromSettings(current),
  );
  if (!parsed.ok) return c.json({ error: "invalid_sponsor_economics" }, 400);
  await sql.begin(async (tx) => {
    await applySponsorEconomics(tx, parsed.value, actorAdminId(c.var.principal));
    await writeAdminAudit(tx, {
      ...auditActor(c.var.principal),
      action: "settings.sponsor_economics_update",
      entityType: "platform_settings",
      metadata: {
        changedFields: parsed.changedFields,
        sponsorEconomics: parsed.value,
      },
    });
  });
  return c.json({ sponsorEconomics: parsed.value });
});

// E7 platform channel (@SpinLetbot) posts toggle, default off. Stored as a
// notifications state record (no migration; user_id null — verify against
// lib/schema). Bot-admin on the platform channel cannot be verified from
// the bundle; enabling asserts ops added the bot as channel admin.
adminSettingsRoute.get("/platform-channel-posts", requireAdminAuth(), async (c) => {
  const sql = db(c);
  const enabled = await sql.begin((tx) => loadPlatformChannelEnabled(tx));
  return c.json({ enabled, channel: PLATFORM_CHANNEL });
});

adminSettingsRoute.put("/platform-channel-posts", requireAdminAuth(), async (c) => {
  const parsedBody = await parseSchemaBody(c.req, {
    enabled: { type: "boolean", error: "invalid_enabled" },
  });
  if (!parsedBody.ok) return c.json({ error: parsedBody.error, field: parsedBody.field }, 400);
  const enabled = parsedBody.body.enabled;
  if (typeof enabled !== "boolean") return c.json({ error: "invalid_enabled" }, 400);
  const sql = db(c);
  await sql.begin(async (tx) => {
    await recordPlatformChannelToggle(tx, enabled);
    await writeAdminAudit(tx, {
      ...auditActor(c.var.principal),
      action: "settings.platform_channel_posts_update",
      entityType: "platform_settings",
      metadata: { enabled, channel: PLATFORM_CHANNEL },
    });
  });
  return c.json({ enabled, channel: PLATFORM_CHANNEL });
});
