import { Hono } from "hono";
import type { AppEnv } from "@/lib/appEnv";
import { db, type DbClient } from "@/lib/db/client";
import type { ItemRow, NotificationPreferencesRow, WalletTransactionRow } from "@/lib/db/types";
import {
  itemColumns,
  notificationPreferenceColumns,
  walletTransactionColumns,
} from "@/lib/db/columns";
import { requireAuth } from "@/api/middleware/auth";
import { parseSchemaBody } from "@/lib/schema";
import {
  cursorTimestamp,
  isCursorTimestamp,
  isIsoDateString,
  pageResult,
  parsePageParams,
} from "@/lib/pagination";
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  parsePreferencesUpdate,
  type NotificationPreferences,
} from "@/lib/notificationPrefs";
import { toItemResponse } from "@/api/routes/items";
import { parseLimitsUpdate } from "@/lib/gapfill";
import {
  limitsResponse,
  loadDailyUsage,
  loadPendingLimits,
  loadUserLimits,
  saveLimit,
} from "@/lib/limits";
import { effectiveLanguage, isLanguage } from "@/lib/i18n";

export const activityRoute = new Hono<AppEnv>();

const TX_TYPES = [
  "topup_crypto",
  "topup_stars",
  "topup_irr",
  "topup_manual",
  "ticket_purchase",
  "refund",
  "payout",
  "referral_bonus",
  "first_charge_bonus",
  "withdrawal_hold",
  "withdrawal_refund",
  "admin_adjustment",
  "escrow_hold",
  "escrow_release",
  "escrow_payout",
  "sponsor_share",
  "listing_fee",
] as const;

/**
 * GET /api/me/tickets?state=all|active|won|lost|refunded&limit=&cursor=
 * My tickets grouped by item, most recent purchase first.
 * { tickets: [{ item, quantity, ticketNumbers, totalSpentUsd, outcome,
 *               firstPurchasedAt, lastPurchasedAt }], nextCursor }
 * outcome: active | won | lost | refunded.
 */
activityRoute.get("/tickets", requireAuth("read"), async (c) => {
  const state = c.req.query("state") ?? "all";
  if (!["all", "active", "won", "lost", "refunded"].includes(state)) {
    return c.json({ error: "invalid_state" }, 400);
  }
  const page = parsePageParams((k) => c.req.query(k), 20, 100);
  if (!page) return c.json({ error: "invalid_pagination" }, 400);
  const k = page.cursor;
  if (k && !(k.length === 2 && isCursorTimestamp(k[0]) && typeof k[1] === "string")) {
    return c.json({ error: "invalid_cursor" }, 400);
  }
  const me = c.var.telegramUser.id;
  const sql = db(c);
  type Row = ItemRow & {
    quantity: string;
    free_count: string;
    ticket_numbers: number[];
    first_purchased_at: Date;
    last_purchased_at: Date;
    draw_status: string | null;
    winner_user_id: string | null;
    cursor_ts: string;
  };
  const rows = await sql<Row[]>`
    select ${itemColumns(sql, "i")}, count(t.id) as quantity,
      (select s.channel_username from sponsors s where s.id = i.sponsor_id) as sponsor_channel,
      array_agg(t.ticket_number order by t.ticket_number) as ticket_numbers,
      min(t.created_at) as first_purchased_at, max(t.created_at) as last_purchased_at,
      d.status as draw_status, d.winner_user_id,
      (select count(*) from wallet_transactions w where w.user_id = ${me}
        and w.type = 'ticket_purchase' and w.reference_id = i.id and w.amount_usd = 0) as free_count,
      to_char(max(t.created_at) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_ts
    from tickets t
    join items i on i.id = t.item_id
    left join draws d on d.item_id = i.id
    where t.user_id = ${me}
      ${state === "active" ? sql`and i.status in ('open', 'sold_out', 'drawing')` : sql``}
      ${state === "won" ? sql`and d.winner_user_id = ${me}` : sql``}
      ${state === "lost" ? sql`and d.id is not null and d.winner_user_id is distinct from ${me} and i.status <> 'refunded'` : sql``}
      ${state === "refunded" ? sql`and i.status = 'refunded'` : sql``}
    group by i.id, d.status, d.winner_user_id
    ${k ? sql`having (max(t.created_at), i.id) < (${k[0] as string}::timestamptz, ${k[1] as string}::uuid)` : sql``}
    order by max(t.created_at) desc, i.id desc
    limit ${page.limit + 1}
  `;
  const { page: pageRows, nextCursor } = pageResult(rows, page.limit, (r) => [
    cursorTimestamp(r, r.last_purchased_at),
    r.id,
  ]);
  return c.json({
    tickets: pageRows.map((r) => ({
      item: toItemResponse(r),
      quantity: Number(r.quantity),
      ticketNumbers: r.ticket_numbers,
      totalSpentUsd:
        Math.round(
          (Number(r.quantity) - Number(r.free_count ?? 0)) * Number(r.ticket_price_usd) * 100,
        ) / 100,
      outcome:
        r.status === "refunded"
          ? "refunded"
          : r.winner_user_id !== null && String(r.winner_user_id) === String(me)
            ? "won"
            : r.draw_status
              ? "lost"
              : "active",
      firstPurchasedAt: new Date(r.first_purchased_at).getTime(),
      lastPurchasedAt: new Date(r.last_purchased_at).getTime(),
    })),
    nextCursor,
  });
});

/**
 * GET /api/me/activity?type=&direction=credit|debit&from=&to=&limit=&cursor=
 * Wallet ledger, newest first. { activity: [...], nextCursor }.
 * (GET /api/wallet keeps its shape and accepts the same pagination/filter params.)
 */
activityRoute.get("/activity", requireAuth("read"), async (c) => {
  const parsed = parseActivityQuery((key) => c.req.query(key));
  if (!parsed.ok) return c.json({ error: parsed.error }, 400);
  const sql = db(c);
  const { rows, nextCursor } = await fetchActivity(sql, c.var.telegramUser.id, parsed.value);
  return c.json({ activity: rows.map(toActivityResponse), nextCursor });
});

export interface ActivityQuery {
  type: string | null;
  direction: "credit" | "debit" | null;
  from: string | null;
  to: string | null;
  limit: number;
  cursor: unknown[] | null;
}

export function parseActivityQuery(
  query: (key: string) => string | undefined,
): { ok: true; value: ActivityQuery } | { ok: false; error: string } {
  const type = query("type") ?? null;
  if (type && !(TX_TYPES as readonly string[]).includes(type)) {
    return { ok: false, error: "invalid_type" };
  }
  const direction = query("direction") ?? null;
  if (direction && direction !== "credit" && direction !== "debit") {
    return { ok: false, error: "invalid_direction" };
  }
  const from = query("from") ?? null;
  const to = query("to") ?? null;
  if (from && !isIsoDateString(from)) return { ok: false, error: "invalid_from" };
  if (to && !isIsoDateString(to)) return { ok: false, error: "invalid_to" };
  const page = parsePageParams(query, 50, 100);
  if (!page) return { ok: false, error: "invalid_pagination" };
  const k = page.cursor;
  if (k && !(k.length === 2 && isCursorTimestamp(k[0]) && typeof k[1] === "string")) {
    return { ok: false, error: "invalid_cursor" };
  }
  return {
    ok: true,
    value: {
      type,
      direction: direction as "credit" | "debit" | null,
      from,
      to,
      limit: page.limit,
      cursor: k,
    },
  };
}

export type ActivityRow = WalletTransactionRow & {
  item_title: string | null;
  item_ticket_price: string | null;
  cursor_ts: string;
};

export async function fetchActivity(
  sql: DbClient,
  userId: number,
  q: ActivityQuery,
): Promise<{ rows: ActivityRow[]; nextCursor: string | null }> {
  const k = q.cursor;
  const rows = await sql<ActivityRow[]>`
    select ${walletTransactionColumns(sql, "t")}, i.title as item_title,
      i.ticket_price_usd as item_ticket_price,
      to_char(t.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_ts
    from wallet_transactions t
    left join items i on i.id = t.reference_id
    where t.user_id = ${userId}
      ${q.type ? sql`and t.type = ${q.type}` : sql``}
      ${q.direction === "credit" ? sql`and t.amount_usd > 0` : sql``}
      ${q.direction === "debit" ? sql`and t.amount_usd < 0` : sql``}
      ${q.from ? sql`and t.created_at >= ${q.from}::timestamptz` : sql``}
      ${q.to ? sql`and t.created_at <= ${q.to}::timestamptz` : sql``}
      ${k ? sql`and (t.created_at, t.id) < (${k[0] as string}::timestamptz, ${k[1] as string}::uuid)` : sql``}
    order by t.created_at desc, t.id desc
    limit ${q.limit + 1}
  `;
  const { page, nextCursor } = pageResult(rows, q.limit, (r) => [
    cursorTimestamp(r, r.created_at),
    r.id,
  ]);
  return { rows: page, nextCursor };
}

export function toActivityResponse(t: ActivityRow) {
  let quantity: number | undefined;
  if (t.type === "ticket_purchase") {
    const metaQty = (t.metadata as { quantity?: unknown })?.quantity;
    if (typeof metaQty === "number") quantity = metaQty;
    else if (t.item_ticket_price && Number(t.item_ticket_price) > 0) {
      quantity = Math.round(Math.abs(Number(t.amount_usd)) / Number(t.item_ticket_price));
    }
  }
  const meta = (t.metadata ?? {}) as Record<string, unknown>;
  const metaNumber = (key: string) =>
    typeof meta[key] === "number" && Number.isFinite(meta[key]) ? (meta[key] as number) : null;
  return {
    id: t.id,
    amountUsd: Number(t.amount_usd),
    currency: typeof meta.currency === "string" ? meta.currency : "USD",
    amountRial: metaNumber("amountRial"),
    amountToman:
      metaNumber("amountRial") === null ? null : (metaNumber("amountRial") as number) / 10,
    lockedRateTomanPerUsd: metaNumber("lockedRateTomanPerUsd"),
    quotedAmountUsd: metaNumber("quotedAmountUsd"),
    usdHeld: metaNumber("usdHeld"),
    type: t.type,
    createdAt: new Date(t.created_at).getTime(),
    itemId:
      t.type === "ticket_purchase" || t.type === "refund" || t.type === "payout"
        ? t.reference_id
        : undefined,
    itemTitle: t.item_title ?? undefined,
    quantity,
  };
}

function prefsResponse(row: NotificationPreferencesRow | undefined): NotificationPreferences {
  if (!row) return { ...DEFAULT_NOTIFICATION_PREFERENCES };
  return {
    drawResults: row.draw_results,
    walletActivity: row.wallet_activity,
    marketing: row.marketing,
  };
}

// GET /api/me/notification-preferences -> { preferences: {drawResults, walletActivity, marketing} }
activityRoute.get("/notification-preferences", requireAuth("read"), async (c) => {
  const sql = db(c);
  const [row] = await sql<NotificationPreferencesRow[]>`
    select ${notificationPreferenceColumns(sql)} from notification_preferences where user_id = ${c.var.telegramUser.id}
  `;
  return c.json({ preferences: prefsResponse(row) });
});

// PUT /api/me/notification-preferences { drawResults?, walletActivity?, marketing? }
// Partial update; at least one boolean required. Honoured by the Telegram notifier.
activityRoute.put("/notification-preferences", requireAuth("write"), async (c) => {
  const parsedBody = await parseSchemaBody(c.req, {
    drawResults: { type: "boolean", error: "invalid_preferences" },
    walletActivity: { type: "boolean", error: "invalid_preferences" },
    marketing: { type: "boolean", error: "invalid_preferences" },
  });
  if (!parsedBody.ok) return c.json({ error: parsedBody.error, field: parsedBody.field }, 400);
  const parsed = parsePreferencesUpdate(parsedBody.body);
  if (!parsed.ok) return c.json({ error: parsed.error }, 400);
  const sql = db(c);
  const [existing] = await sql<NotificationPreferencesRow[]>`
    select ${notificationPreferenceColumns(sql)} from notification_preferences where user_id = ${c.var.telegramUser.id}
  `;
  const merged = { ...prefsResponse(existing), ...parsed.value };
  const [row] = await sql<NotificationPreferencesRow[]>`
    insert into notification_preferences (user_id, draw_results, wallet_activity, marketing, updated_at)
    values (${c.var.telegramUser.id}, ${merged.drawResults}, ${merged.walletActivity}, ${merged.marketing}, now())
    on conflict (user_id) do update
      set draw_results = excluded.draw_results,
          wallet_activity = excluded.wallet_activity,
          marketing = excluded.marketing,
          updated_at = now()
    returning ${notificationPreferenceColumns(sql)}
  `;
  return c.json({ preferences: prefsResponse(row) });
});

// GET /api/me/language -> { language: "en" | "fa" } (effective language;
// seeded from Telegram language_code, default "en").
activityRoute.get("/language", requireAuth("read"), async (c) => {
  const row = await c.var.loadUserRow();
  return c.json({ language: effectiveLanguage(row?.language) });
});

// PUT /api/me/language { language: "en" | "fa" } -> { language }
// Explicit choice: stored with language_explicit=true, so later Telegram
// initData language_code seeding never overwrites it. Applies to
// notifications created after this call; existing records are unchanged.
activityRoute.put("/language", requireAuth("write"), async (c) => {
  const parsedBody = await parseSchemaBody(c.req, {
    language: { type: "string", error: "invalid_language" },
  });
  if (!parsedBody.ok) return c.json({ error: parsedBody.error, field: parsedBody.field }, 400);
  const language = parsedBody.body.language;
  if (!isLanguage(language)) return c.json({ error: "invalid_language", field: "language" }, 400);
  const sql = db(c);
  await sql`
    update users set language = ${language}, language_explicit = true
    where telegram_id = ${c.var.telegramUser.id}
  `;
  return c.json({ language });
});

// GET /api/me/limits -> { limits: {dailyDepositLimitUsd, dailyTicketSpendLimitUsd},
//   usage: {depositUsedTodayUsd, ticketSpendUsedTodayUsd, depositRemainingTodayUsd,
//           ticketSpendRemainingTodayUsd, dayStartUtc, resetsAt} }
// Null limit = no limit. Usage is per UTC day (see lib/limits.ts for what counts).
activityRoute.get("/limits", requireAuth("read"), async (c) => {
  const sql = db(c);
  const [limits, usage, pending] = await Promise.all([
    loadUserLimits(sql, c.var.telegramUser.id),
    loadDailyUsage(sql, c.var.telegramUser.id),
    loadPendingLimits(sql, c.var.telegramUser.id),
  ]);
  return c.json({ ...limitsResponse(limits, usage), pending });
});

// PUT /api/me/limits { dailyDepositLimitUsd?, dailyTicketSpendLimitUsd? }
// Partial update; 0/null clears a limit. Lowering below today's usage is allowed
// and blocks further deposits/purchases until UTC midnight. Same response as GET.
activityRoute.put("/limits", requireAuth("write"), async (c) => {
  const limitField = { type: "number", nullable: true } as const;
  const parsedBody = await parseSchemaBody(c.req, {
    dailyDepositLimitUsd: { ...limitField, error: "invalid_deposit_limit" },
    dailyTicketSpendLimitUsd: { ...limitField, error: "invalid_ticket_spend_limit" },
    depositLimitUsd: { ...limitField, error: "invalid_deposit_limit" },
    ticketSpendLimitUsd: { ...limitField, error: "invalid_ticket_spend_limit" },
  });
  if (!parsedBody.ok) return c.json({ error: parsedBody.error, field: parsedBody.field }, 400);
  const sql = db(c);
  const me = c.var.telegramUser.id;
  const error = await sql.begin(async (tx) => {
    await tx`select 1 from users where telegram_id = ${me} for update`;
    const current = await loadUserLimits(tx, me);
    const parsed = parseLimitsUpdate(parsedBody.body, current);
    if (!parsed.ok) return parsed.error;
    const body = parsedBody.body;
    // Only touch limits named in the request, so a partial update keeps queued changes.
    if ("dailyDepositLimitUsd" in body || "depositLimitUsd" in body) {
      const next = parsed.value.dailyDepositLimitUsd;
      await saveLimit(tx, me, "deposit", current.dailyDepositLimitUsd, next);
    }
    if ("dailyTicketSpendLimitUsd" in body || "ticketSpendLimitUsd" in body) {
      const next = parsed.value.dailyTicketSpendLimitUsd;
      await saveLimit(tx, me, "ticket_spend", current.dailyTicketSpendLimitUsd, next);
    }
    return null;
  });
  if (error) return c.json({ error }, 400);
  const [limits, usage, pending] = await Promise.all([
    loadUserLimits(sql, me),
    loadDailyUsage(sql, me),
    loadPendingLimits(sql, me),
  ]);
  return c.json({ ...limitsResponse(limits, usage), pending });
});

// 18+ self-declaration, required before buying tickets or withdrawing.
activityRoute.put("/age-confirmation", requireAuth("write"), async (c) => {
  const parsedBody = await parseSchemaBody(c.req, {
    confirmed: { type: "boolean", error: "invalid_confirmation" },
  });
  if (!parsedBody.ok) return c.json({ error: parsedBody.error, field: parsedBody.field }, 400);
  if (parsedBody.body.confirmed !== true) return c.json({ error: "invalid_confirmation" }, 400);
  const sql = db(c);
  await sql`
    update users set age_confirmed_at = coalesce(age_confirmed_at, now())
    where telegram_id = ${c.var.telegramUser.id}
  `;
  return c.json({ ageConfirmed: true });
});
