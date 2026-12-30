import { fetchTonUsdRate, tonDeeplink, TON_QUOTE_TTL_MS } from "@/lib/payments/ton";
import { loadWithdrawableBalance } from "@/lib/withdrawable";
import { Hono } from "hono";
import { reportError } from "@/lib/logger";
import type { AppEnv } from "@/lib/appEnv";
import { db } from "@/lib/db/client";
import type { WalletTopupRequestRow, WithdrawalRequestRow } from "@/lib/db/types";
import { topupColumns, withdrawalColumns } from "@/lib/db/columns";
import { requireAuth } from "@/api/middleware/auth";
import { createStarsInvoiceLink, STARS_INVOICE_TTL_MS } from "@/lib/payments/providers";
import {
  validateManualTopup,
  validateRialTopup,
  validateRialWithdrawal,
  validateStarsAmount,
  MIN_TOPUP_USD,
  validateWithdrawal,
} from "@/lib/payments/validation";
import {
  centsToUsdString,
  holdRialWithdrawal,
  isRialTopupBody,
  isRialWithdrawalBody,
  MAX_USD_CENTS,
  parseDecimalRate,
  quoteRialTopup,
  usdStringToCents,
} from "@/lib/payments/rial";
import { isUuid, isValidIdempotencyKey } from "@/lib/http";
import { EMPTY_BODY_SCHEMA, parseSchemaBody, type Schema } from "@/lib/schema";
import { roundUsd } from "@/lib/economics";
import { dispatchOutboxSoon, enqueueOutbox } from "@/lib/outbox";
import { fetchActivity, parseActivityQuery, toActivityResponse } from "@/api/routes/activity";
import { quoteStars } from "@/lib/gapfill";
import { checkDepositLimit } from "@/lib/limits";
import { RouteError, routeErrorResponse } from "@/lib/errors";
import { cursorTimestamp, isCursorTimestamp, pageResult, parsePageParams } from "@/lib/pagination";
import { walletWriteLimiter } from "@/lib/auth/rateLimit";
import { rateLimit } from "@/api/middleware/rateLimit";

// Item 6: wallet writes bounded per user+IP (30/min) on top of row locks,
// idempotency and persisted daily limits. 429 shape: see middleware/rateLimit.ts.
const walletWriteLimit = rateLimit({
  scope: "wallet-write",
  limiter: walletWriteLimiter,
  key: "userIp",
});

// Shared ?limit=&cursor= parsing for the wallet lists (default 50, max 100,
// keyset on (created_at, id) desc). Invalid input -> 400, never a silent clamp.
function parseWalletPage(query: (k: string) => string | undefined) {
  const page = parsePageParams(query, 50, 100);
  if (!page) return null;
  const k = page.cursor;
  if (k && !(k.length === 2 && isCursorTimestamp(k[0]) && typeof k[1] === "string")) return null;
  return page;
}

// Item 16 wire schemas (Beta shapes incl. aliases). The top-up body is a
// union of the stars/manual/rial shapes; branch validators below still
// enforce which fields each branch requires.
export const STARS_QUOTE_SCHEMA: Schema = {
  amountStars: { type: "integer", nullable: true, error: "invalid_stars_amount" },
  requestedAmount: { type: "integer", nullable: true, error: "invalid_stars_amount" },
};
export const TOPUP_SCHEMA: Schema = {
  method: { type: "string", error: "invalid_method" },
  manualMethod: { type: "string", nullable: true, error: "invalid_manual_method" },
  currency: { type: "string", nullable: true, error: "invalid_currency" },
  amountUsd: { type: "number", nullable: true, error: "invalid_amount" },
  requestedAmountUsd: { type: "number", nullable: true, error: "invalid_amount" },
  amountStars: { type: "integer", nullable: true, error: "invalid_stars_amount" },
  requestedAmount: { type: "integer", nullable: true, error: "invalid_stars_amount" },
  amountRial: { type: "rial", nullable: true, error: "invalid_amount_rial" },
  amountToman: { type: "toman", nullable: true, error: "invalid_amount_toman" },
  receiptReference: { type: "string", nullable: true, error: "reference_required" },
  reference: { type: "string", nullable: true, error: "reference_required" },
  referenceNote: { type: "string", nullable: true, error: "reference_required" },
  receiptUrl: { type: "string", nullable: true, error: "invalid_receipt_url" },
  note: { type: "string", nullable: true, error: "invalid_note" },
  idempotencyKey: { type: "string", nullable: true, error: "invalid_idempotency_key" },
};
export const WITHDRAWAL_SCHEMA: Schema = {
  amountUsd: { type: "number", nullable: true, error: "invalid_amount" },
  amountRial: { type: "rial", nullable: true, error: "invalid_amount_rial" },
  amountToman: { type: "toman", nullable: true, error: "invalid_amount_toman" },
  currency: { type: "string", nullable: true, error: "invalid_currency" },
  method: { type: "string", nullable: true, error: "invalid_method" },
  destination: { type: "string", error: "destination_required" },
  note: { type: "string", nullable: true, error: "invalid_note" },
  idempotencyKey: { type: "string", nullable: true, error: "invalid_idempotency_key" },
};

export const walletRoute = new Hono<AppEnv>();

async function loadMinDepositUsd(sql: ReturnType<typeof db>): Promise<number> {
  const [row] = await sql<{ min_deposit_usd: string }[]>`
    select min_deposit_usd from platform_settings where id = true
  `;
  return Number(row?.min_deposit_usd ?? MIN_TOPUP_USD);
}

// GET /api/wallet — balance + ledger page. Accepts the activity pagination/filter
// params (type, direction, from, to, limit, cursor); response adds nextCursor.
walletRoute.get("/", requireAuth("read"), async (c) => {
  const telegramUser = c.var.telegramUser;
  const parsed = parseActivityQuery((k) => c.req.query(k));
  if (!parsed.ok) return c.json({ error: parsed.error }, 400);
  const sql = db(c);
  // Balance (ledger-derived, covering index, never cached) and the activity
  // page are independent reads: fetch in parallel (item 30). They were
  // separate snapshots when sequential too; no money decision uses this.
  const [[balanceRow], { rows, nextCursor }, withdrawable] = await Promise.all([
    sql<{ balance: string }[]>`
      select coalesce(sum(amount_usd), 0) as balance
      from wallet_transactions where user_id = ${telegramUser.id}
    `,
    fetchActivity(sql, telegramUser.id, parsed.value),
    loadWithdrawableBalance(sql, telegramUser.id),
  ]);
  return c.json({
    balanceUsd: Number(balanceRow?.balance ?? 0),
    withdrawableUsd: Number(withdrawable),
    transactions: rows.map(toActivityResponse),
    nextCursor,
  });
});

/**
 * POST /api/wallet/topup
 *  - Stars (automated): { method: "stars", requestedAmount: <stars count> }
 *    -> { requestId, method, status, invoiceUrl, starsCount, quotedRate, quotedAmountUsd, expiresAt }
 *    Rate + USD amount are quote-locked at invoice creation (audit P1).
 *  - Manual (admin-reviewed): { method: "manual", manualMethod: "usdt"|"bnb"|"irr"|"bank"|"other",
 *      amountUsd, reference, receiptUrl? }
 *    Legacy { method: "usdt"|"bnb"|"irr", amountUsd, reference, receiptUrl? } is treated the
 *    same way. NO deposit address / gateway URL is ever returned (audit P0-2); the response
 *    is { requestId, method: "manual", manualMethod, status: "pending", amountUsd, instructions }
 *    and credit happens only on admin approval.
 */

/**
 * POST /api/wallet/topup/stars/quote { amountStars }
 * Quote ONLY: creates no top-up row and no invoice. The quote is indicative
 * (expiresAt is a freshness hint, 5 min); the binding rate is locked when the
 * user confirms via POST /api/wallet/topup { method: "stars", amountStars },
 * exactly as before. Same amount bounds as the invoice path.
 * -> { quote: { amountStars, quotedAmountUsd, starsToUsdRate, indicative, expiresAt },
 *      amountStars, quotedAmountUsd, starsToUsdRate, indicative, expiresAt }
 */
walletRoute.post("/topup/stars/quote", requireAuth("write"), walletWriteLimit, async (c) => {
  const parsedBody = await parseSchemaBody(c.req, STARS_QUOTE_SCHEMA);
  if (!parsedBody.ok) return c.json({ error: parsedBody.error, field: parsedBody.field }, 400);
  const body = parsedBody.body;
  const amount = validateStarsAmount(body.amountStars ?? body.requestedAmount);
  if (!amount.ok) return c.json({ error: amount.error }, 400);
  const sql = db(c);
  // Independent reads in parallel (item 30); check order preserved below.
  const [[quoter], [rateRow]] = await Promise.all([
    sql<{ banned_at: Date | null }[]>`
      select banned_at from users where telegram_id = ${c.var.telegramUser.id}
    `,
    sql<{ stars_to_usd_rate: string; min_deposit_usd: string }[]>`
      select stars_to_usd_rate, min_deposit_usd from platform_settings where id = true
    `,
  ]);
  if (quoter?.banned_at) return c.json({ error: "account_suspended" }, 403);
  if (!rateRow) return c.json({ error: "settings_not_seeded" }, 500);
  const quote = quoteStars(amount.stars, Number(rateRow.stars_to_usd_rate));
  if (quote.quotedAmountUsd < Number(rateRow.min_deposit_usd))
    return c.json({ error: "deposit_below_minimum" }, 400);
  return c.json({ quote, ...quote });
});

// Called when the user closes the Telegram payment sheet without paying, so the
// request stops counting against the daily deposit limit. "expired" makes
// pre-checkout refuse the invoice, while an already-charged payment is still
// credited by successful_payment.
walletRoute.post(
  "/topup/:rail{stars|ton}/:id/cancel",
  requireAuth("write"),
  walletWriteLimit,
  async (c) => {
    const sql = db(c);
    const rows = await sql`
    update wallet_topup_requests set status = 'expired'
    where id::text = ${c.req.param("id")} and user_id = ${c.var.telegramUser.id}
      and method in ('stars', 'ton') and status = 'pending'
    returning id
  `;
    return c.json({ cancelled: rows.length > 0 });
  },
);

walletRoute.post("/topup", requireAuth("write"), walletWriteLimit, async (c) => {
  const telegramUser = c.var.telegramUser;
  const parsedBody = await parseSchemaBody(c.req, TOPUP_SCHEMA);
  if (!parsedBody.ok) return c.json({ error: parsedBody.error, field: parsedBody.field }, 400);
  const body = parsedBody.body;
  if (
    body.idempotencyKey !== undefined &&
    body.idempotencyKey !== null &&
    !isValidIdempotencyKey(body.idempotencyKey)
  ) {
    return c.json({ error: "invalid_idempotency_key" }, 400);
  }
  const method = typeof body.method === "string" ? body.method : "";
  const sql = db(c);

  if (method === "stars") {
    const amount = validateStarsAmount(body.amountStars ?? body.requestedAmount);
    if (!amount.ok) return c.json({ error: amount.error }, 400);
    const providerRef = `stars_${crypto.randomUUID()}`;
    const expiresAt = new Date(Date.now() + STARS_INVOICE_TTL_MS);
    // User row lock serializes deposit-limit checks across concurrent submissions.
    // The invoice itself is created after commit (external call, no lock held);
    // rate + USD amount are quote-locked on the row at creation, as before.
    let created: { row: WalletTopupRequestRow; quotedRate: number; quotedAmountUsd: number };
    try {
      created = await sql.begin(async (tx) => {
        const [actor] = await tx<{ banned_at: Date | null }[]>`
          select banned_at from users where telegram_id = ${telegramUser.id} for update
        `;
        if (actor?.banned_at) throw new RouteError(403, "account_suspended");
        const [rateRow] = await tx<{ stars_to_usd_rate: string; min_deposit_usd: string }[]>`
          select stars_to_usd_rate, min_deposit_usd from platform_settings where id = true
        `;
        if (!rateRow) throw new RouteError(500, "settings_not_seeded");
        const quotedRate = Number(rateRow.stars_to_usd_rate);
        const quotedAmountUsd = roundUsd(amount.stars * quotedRate);
        if (quotedAmountUsd < Number(rateRow.min_deposit_usd))
          throw new RouteError(400, "deposit_below_minimum");
        const breach = await checkDepositLimit(tx, telegramUser.id, quotedAmountUsd);
        if (breach) throw new RouteError(403, breach.error, breach);
        const [row] = await tx<WalletTopupRequestRow[]>`
          insert into wallet_topup_requests
            (user_id, method, status, requested_amount, provider_ref, quoted_rate, quoted_amount_usd, expires_at)
          values (${telegramUser.id}, 'stars', 'pending', ${amount.stars}, ${providerRef},
                  ${quotedRate}, ${quotedAmountUsd}, ${expiresAt})
          returning ${topupColumns(tx)}
        `;
        if (!row) throw new RouteError(500, "failed_to_create_topup");
        return { row, quotedRate, quotedAmountUsd };
      });
    } catch (err) {
      if (err instanceof RouteError) return routeErrorResponse(c, err);
      throw err;
    }
    const { row, quotedRate, quotedAmountUsd } = created;

    let invoiceUrl: string;
    try {
      invoiceUrl = await createStarsInvoiceLink({
        botToken: c.env.BOT_TOKEN,
        starsCount: amount.stars,
        payload: providerRef,
      });
    } catch (err) {
      await sql`update wallet_topup_requests set status = 'failed' where id = ${row.id}`;
      reportError(err, { msg: "stars_invoice_failed", requestId: c.var.requestId }, c.env);
      return c.json({ error: "invoice_creation_failed" }, 502);
    }

    // Bounded expiry polling via outbox/queue (never an infinite re-enqueue loop).
    await sql.begin(async (tx) => {
      await enqueueOutbox(tx, { type: "poll_payment_confirmation", topupRequestId: row.id });
    });
    dispatchOutboxSoon(sql, c.env);

    return c.json({
      requestId: row.id,
      method: "stars",
      status: row.status,
      invoiceUrl,
      starsCount: amount.stars,
      quotedRate,
      quotedAmountUsd,
      expiresAt: expiresAt.getTime(),
    });
  }

  // TON: { method: "ton", amountUsd } -> pay `amountNano` to `address` with
  // `comment`; syncTonDeposits credits what actually arrives.
  if (method === "ton") {
    const address = c.env.TON_DEPOSIT_ADDRESS;
    if (!address) return c.json({ error: "method_unavailable" }, 400);
    const amountUsd = typeof body.amountUsd === "number" ? roundUsd(body.amountUsd) : NaN;
    if (!(amountUsd > 0 && amountUsd <= 10_000)) {
      return c.json({ error: "invalid_amount" }, 400);
    }
    if (amountUsd < (await loadMinDepositUsd(sql))) {
      return c.json({ error: "deposit_below_minimum" }, 400);
    }
    const rate = await fetchTonUsdRate();
    if (rate === null) return c.json({ error: "rate_unavailable" }, 503);
    // Rounded up to 4 decimals so paying the quote never credits less.
    const amountNano = Math.ceil((amountUsd / rate) * 1e4) * 100_000;
    const comment = `r-${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
    const expiresAt = new Date(Date.now() + TON_QUOTE_TTL_MS);
    let row: WalletTopupRequestRow | undefined;
    try {
      row = await sql.begin(async (tx) => {
        const [actor] = await tx<{ banned_at: Date | null }[]>`
          select banned_at from users where telegram_id = ${telegramUser.id} for update
        `;
        if (actor?.banned_at) throw new RouteError(403, "account_suspended");
        const breach = await checkDepositLimit(tx, telegramUser.id, amountUsd);
        if (breach) throw new RouteError(403, breach.error, breach);
        const [inserted] = await tx<WalletTopupRequestRow[]>`
          insert into wallet_topup_requests
            (user_id, method, status, requested_amount, provider_ref, quoted_rate,
             quoted_amount_usd, expires_at)
          values (${telegramUser.id}, 'ton', 'pending', ${amountUsd}, ${comment},
                  ${rate}, ${amountUsd}, ${expiresAt})
          returning ${topupColumns(tx)}
        `;
        if (!inserted) throw new RouteError(500, "failed_to_create_topup");
        return inserted;
      });
    } catch (err) {
      if (err instanceof RouteError) return routeErrorResponse(c, err);
      throw err;
    }
    return c.json(
      {
        requestId: row.id,
        method: "ton",
        status: row.status,
        address,
        comment,
        amountNano,
        amountTon: amountNano / 1e9,
        amountUsd,
        tonUsdRate: rate,
        paymentUrl: tonDeeplink(address, amountNano, comment),
        expiresAt: expiresAt.getTime(),
      },
      201,
    );
  }

  // Rial top-up: { method: "irr", amountRial, receiptReference, note? } (amountToman
  // alias x10). Rate locked at submission from platform_settings.usd_to_toman_rate;
  // quoted USD floored to the cent. Admin approval credits the locked quote exactly
  // once (see confirmation.ts). Legacy { method: "irr", amountUsd } stays USD manual.
  if (isRialTopupBody(body)) {
    const validated = validateRialTopup(body);
    if (!validated.ok) return c.json({ error: validated.error }, 400);
    const v = validated.value;
    const [duplicate] = await sql<{ id: string }[]>`
      select id from wallet_topup_requests
      where method = 'manual' and reference_note = ${v.reference}
        and status in ('pending', 'confirmed')
      limit 1
    `;
    if (duplicate) return c.json({ error: "duplicate_receipt_reference" }, 409);
    let created: { row: WalletTopupRequestRow; quote: ReturnType<typeof quoteRialTopup> } | null;
    try {
      created = await sql.begin(async (tx) => {
        const [actor] = await tx<{ banned_at: Date | null }[]>`
          select banned_at from users where telegram_id = ${telegramUser.id} for update
        `;
        if (actor?.banned_at) throw new RouteError(403, "account_suspended");
        await tx`select pg_advisory_xact_lock(hashtext(${v.reference}))`;
        const [escrow] = await tx`
          select 1 from campaigns where escrow_receipt_reference = ${v.reference}
            and escrow_status in ('pending_review','locked','paid_out','released','held')
        `;
        if (escrow) throw new RouteError(409, "duplicate_receipt_reference");
        // Item 25: FOR SHARE, not FOR UPDATE. The locked rate must be
        // the rate at submission, serialized against an admin rate
        // change -- a share lock does exactly that: it conflicts with
        // the admin UPDATE's row lock, so we either read the old rate
        // before the admin commits (and hold the share to commit, so
        // the stored locked rate stays the one we quoted), or we block
        // until the admin commits and READ COMMITTED re-reads the new
        // rate. Concurrent rial submissions share instead of
        // serializing against each other on the singleton settings row.
        const [rateRow] = await tx<{ usd_to_toman_rate: string; min_deposit_toman: number }[]>`
          select usd_to_toman_rate, min_deposit_toman from platform_settings where id = true for share
        `;
        if (!rateRow) throw new RouteError(500, "settings_not_seeded");
        const rate = parseDecimalRate(rateRow.usd_to_toman_rate);
        if (!rate) throw new RouteError(500, "invalid_rate");
        const quote = quoteRialTopup(v.amountRial, rate);
        // Toman minimum is its own setting, independent of the rate. 1 toman = 10 rial.
        if (v.amountRial < BigInt(rateRow.min_deposit_toman) * 10n)
          throw new RouteError(400, "deposit_below_minimum");
        if (quote.usdCents <= 0n) throw new RouteError(400, "quoted_amount_too_small");
        if (quote.usdCents > MAX_USD_CENTS) throw new RouteError(400, "invalid_amount");
        const breach = await checkDepositLimit(tx, telegramUser.id, quote.usd);
        if (breach) throw new RouteError(403, breach.error, breach);
        const [row] = await tx<WalletTopupRequestRow[]>`
          insert into wallet_topup_requests
            (user_id, method, status, requested_amount, manual_method, reference_note,
             receipt_url, metadata, currency, amount_rial, locked_rate_toman_per_usd,
             quoted_amount_usd)
          values (${telegramUser.id}, 'manual', 'pending', null, 'irr',
                  ${v.reference}, ${v.receiptUrl},
                  ${tx.json(JSON.parse(JSON.stringify({ note: v.note })))},
                  'IRR', ${v.amountRial.toString()}, ${rate.text}, ${quote.usdText})
          returning ${topupColumns(tx)}
        `;
        if (!row) throw new RouteError(500, "failed_to_create_topup");
        return { row, quote };
      });
    } catch (err) {
      if (err instanceof RouteError) return routeErrorResponse(c, err);
      if ((err as { code?: string })?.code === "23505") {
        return c.json({ error: "duplicate_receipt_reference" }, 409);
      }
      throw err;
    }
    const { row, quote } = created;
    return c.json(
      {
        requestId: row.id,
        method: "manual",
        manualMethod: "irr",
        status: row.status,
        currency: "IRR",
        amountRial: Number(v.amountRial),
        amountToman: quote.amountToman,
        lockedRateTomanPerUsd: quote.lockedRateTomanPerUsd,
        quotedAmountUsd: quote.usd,
        amountUsd: quote.usd,
        receiptReference: v.reference,
        instructions:
          "Rial top-up submitted for admin review at the locked rate. Your wallet is credited the quoted USD amount only after an admin verifies your payment reference.",
      },
      201,
    );
  }

  if (
    [
      "manual",
      "bank_transfer",
      "crypto",
      "crypto_usdt",
      "crypto_bnb",
      "other",
      "usdt",
      "bnb",
      "irr",
      "bank",
    ].includes(method)
  ) {
    const validated = validateManualTopup(
      body,
      method === "manual" ? undefined : method,
      await loadMinDepositUsd(sql),
    );
    if (!validated.ok) return c.json({ error: validated.error }, 400);
    const v = validated.value;
    let row: WalletTopupRequestRow | undefined;
    try {
      row = await sql.begin(async (tx) => {
        const [actor] = await tx<{ banned_at: Date | null }[]>`
          select banned_at from users where telegram_id = ${telegramUser.id} for update
        `;
        if (actor?.banned_at) throw new RouteError(403, "account_suspended");
        await tx`select pg_advisory_xact_lock(hashtext(${v.reference}))`;
        const [escrow] = await tx`
          select 1 from campaigns where escrow_receipt_reference = ${v.reference}
            and escrow_status in ('pending_review','locked','paid_out','released','held')
        `;
        if (escrow) throw new RouteError(409, "duplicate_receipt_reference");
        // Duplicate receipt references are blocked (same reference can't be claimed
        // twice while pending/confirmed; DB unique index backs this check).
        const [duplicate] = await tx<{ id: string }[]>`
          select id from wallet_topup_requests
          where method = 'manual' and reference_note = ${v.reference}
            and status in ('pending', 'confirmed')
          limit 1
        `;
        if (duplicate) throw new RouteError(409, "duplicate_receipt_reference");
        const breach = await checkDepositLimit(tx, telegramUser.id, v.amountUsd);
        if (breach) throw new RouteError(403, breach.error, breach);
        const [inserted] = await tx<WalletTopupRequestRow[]>`
          insert into wallet_topup_requests
            (user_id, method, status, requested_amount, manual_method, reference_note, receipt_url, metadata)
          values (${telegramUser.id}, 'manual', 'pending', ${v.amountUsd}, ${v.manualMethod},
                  ${v.reference}, ${v.receiptUrl},
                  ${tx.json(JSON.parse(JSON.stringify({ note: typeof body.note === "string" ? body.note.slice(0, 500) : null })))})
          returning ${topupColumns(tx)}
        `;
        if (!inserted) throw new RouteError(500, "failed_to_create_topup");
        return inserted;
      });
    } catch (err) {
      if (err instanceof RouteError) return routeErrorResponse(c, err);
      if ((err as { code?: string })?.code === "23505") {
        return c.json({ error: "duplicate_receipt_reference" }, 409);
      }
      throw err;
    }
    return c.json(
      {
        requestId: row.id,
        method: "manual",
        manualMethod: v.manualMethod,
        status: row.status,
        amountUsd: v.amountUsd,
        receiptReference: v.reference,
        instructions:
          "Manual top-up submitted for admin review. Your wallet is credited only after an admin verifies your payment reference.",
      },
      201,
    );
  }

  return c.json({ error: "invalid_method" }, 400);
});

function toTopupResponse(row: WalletTopupRequestRow) {
  const amountRial = row.amount_rial ? Number(row.amount_rial) : null;
  return {
    id: row.id,
    method: row.method,
    manualMethod: row.manual_method,
    status: row.status,
    currency: row.currency ?? "USD",
    amountRial,
    amountToman: amountRial === null ? null : amountRial / 10,
    lockedRateTomanPerUsd: row.locked_rate_toman_per_usd
      ? Number(row.locked_rate_toman_per_usd)
      : null,
    amountUsd: row.amount_usd ? Number(row.amount_usd) : null,
    requestedAmount: row.requested_amount ? Number(row.requested_amount) : null,
    quotedRate: row.quoted_rate ? Number(row.quoted_rate) : null,
    quotedAmountUsd: row.quoted_amount_usd ? Number(row.quoted_amount_usd) : null,
    reference: row.reference_note,
    receiptUrl: row.receipt_url,
    reviewNote: row.review_note,
    expiresAt: row.expires_at ? new Date(row.expires_at).getTime() : null,
    createdAt: new Date(row.created_at).getTime(),
    confirmedAt: row.confirmed_at ? new Date(row.confirmed_at).getTime() : null,
  };
}

walletRoute.get("/topup", requireAuth("read"), async (c) => {
  const page = parseWalletPage((k) => c.req.query(k));
  if (!page) return c.json({ error: "invalid_pagination" }, 400);
  const k = page.cursor;
  const sql = db(c);
  const rows = await sql<(WalletTopupRequestRow & { cursor_ts: string })[]>`
    select ${topupColumns(sql)},
           to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_ts
    from wallet_topup_requests
    where user_id = ${c.var.telegramUser.id}
      ${k ? sql`and (created_at, id) < (${k[0] as string}::timestamptz, ${k[1] as string}::uuid)` : sql``}
    order by created_at desc, id desc limit ${page.limit + 1}
  `;
  const { page: pageRows, nextCursor } = pageResult(rows, page.limit, (r) => [
    cursorTimestamp(r, r.created_at),
    r.id,
  ]);
  return c.json({ topups: pageRows.map(toTopupResponse), nextCursor });
});

walletRoute.get("/topup/:id", requireAuth("read"), async (c) => {
  const topupId = c.req.param("id");
  if (!isUuid(topupId)) return c.json({ error: "invalid_id" }, 400);
  const sql = db(c);
  const [row] = await sql<WalletTopupRequestRow[]>`
    select ${topupColumns(sql)} from wallet_topup_requests
    where id = ${topupId} and user_id = ${c.var.telegramUser.id}
  `;
  if (!row) return c.json({ error: "not_found" }, 404);

  let bonusAmountUsd = 0;
  if (row.status === "confirmed") {
    const [bonusRow] = await sql<{ amount_usd: string }[]>`
      select amount_usd from wallet_transactions
      where reference_id = ${row.id} and type = 'first_charge_bonus'
    `;
    if (bonusRow) bonusAmountUsd = Number(bonusRow.amount_usd);
  }
  return c.json({
    ...toTopupResponse(row),
    isFirstChargeBonus: bonusAmountUsd > 0,
    bonusAmountUsd: bonusAmountUsd > 0 ? bonusAmountUsd : undefined,
  });
});

/**
 * POST /api/wallet/withdrawals { amountUsd, method?, destination, note?, idempotencyKey? }
 * Holds (debits) the amount immediately under the user row lock so it can't be spent or
 * withdrawn twice; admin then marks paid (no further ledger movement) or rejects
 * (exactly-one refund credit). See adminQueues.ts.
 */
walletRoute.post("/withdrawals", requireAuth("write"), walletWriteLimit, async (c) => {
  const telegramUser = c.var.telegramUser;
  const parsedBody = await parseSchemaBody(c.req, WITHDRAWAL_SCHEMA);
  if (!parsedBody.ok) return c.json({ error: parsedBody.error, field: parsedBody.field }, 400);
  const body = parsedBody.body;
  const idempotencyKey = body.idempotencyKey ?? c.req.header("Idempotency-Key");
  if (idempotencyKey !== undefined && !isValidIdempotencyKey(idempotencyKey)) {
    return c.json({ error: "invalid_idempotency_key" }, 400);
  }
  const sql = db(c);

  // Rial withdrawal: { currency: "IRR", amountRial, method: "irr", destination,
  // note?, idempotencyKey? } (amountToman alias). Rate locked at request; USD hold
  // ceiled to the cent and debited immediately. Mark-paid pays the exact rial
  // out-of-band; reject refunds the exact USD hold once (adminQueues.ts).
  if (isRialWithdrawalBody(body)) {
    const validated = validateRialWithdrawal(body);
    if (!validated.ok) return c.json({ error: validated.error }, 400);
    const v = validated.value;
    try {
      const result = await sql.begin(async (tx) => {
        const [actor] = await tx<{ banned_at: Date | null; age_confirmed_at: Date | null }[]>`
          select banned_at, age_confirmed_at from users where telegram_id = ${telegramUser.id} for update
        `;
        if (idempotencyKey) {
          const [prior] = await tx<WithdrawalRequestRow[]>`
            select ${withdrawalColumns(tx)} from withdrawal_requests
            where user_id = ${telegramUser.id} and idempotency_key = ${idempotencyKey}
          `;
          if (prior) return { row: prior, replay: true };
        }
        // Banned users cannot start withdrawals; pending ones stay admin-actionable.
        if (actor?.banned_at) throw new RouteError(403, "account_suspended");
        if (!actor?.age_confirmed_at) throw new RouteError(403, "age_confirmation_required");
        // FOR SHARE: same rate-lock semantics as the rial top-up path
        // (serialized vs admin rate change, shared among submissions).
        const [rateRow] = await tx<{ usd_to_toman_rate: string }[]>`
          select usd_to_toman_rate from platform_settings where id = true for share
        `;
        if (!rateRow) throw new RouteError(500, "settings_not_seeded");
        const rate = parseDecimalRate(rateRow.usd_to_toman_rate);
        if (!rate) throw new RouteError(500, "invalid_rate");
        const hold = holdRialWithdrawal(v.amountRial, rate);
        if (hold.usdCents > MAX_USD_CENTS) throw new RouteError(400, "invalid_amount");
        const withdrawable = await loadWithdrawableBalance(tx, telegramUser.id);
        const balanceCents = usdStringToCents(withdrawable);
        if (balanceCents === null || balanceCents < hold.usdCents) {
          throw new RouteError(402, "insufficient_balance");
        }
        const [row] = await tx<WithdrawalRequestRow[]>`
          insert into withdrawal_requests
            (user_id, amount_usd, method, destination, note, idempotency_key,
             currency, amount_rial, locked_rate_toman_per_usd, usd_held)
          values (${telegramUser.id}, ${hold.usdText}, 'irr', ${v.destination}, ${v.note},
                  ${idempotencyKey ?? null}, 'IRR', ${v.amountRial.toString()},
                  ${rate.text}, ${hold.usdText})
          returning ${withdrawalColumns(tx)}
        `;
        if (!row) throw new RouteError(500, "failed_to_create_withdrawal");
        await tx`
          insert into wallet_transactions (user_id, amount_usd, type, reference_id, metadata)
          values (${telegramUser.id}, ${centsToUsdString(-hold.usdCents)}, 'withdrawal_hold',
                  ${row.id},
                  ${tx.json({
                    method: "irr",
                    currency: "IRR",
                    amountRial: Number(v.amountRial),
                    lockedRateTomanPerUsd: hold.lockedRateTomanPerUsd,
                    usdHeld: hold.usd,
                  })})
        `;
        return { row, replay: false };
      });
      return c.json(
        { withdrawal: toWithdrawalResponse(result.row), idempotentReplay: result.replay },
        result.replay ? 200 : 201,
      );
    } catch (err) {
      if (err instanceof RouteError) return routeErrorResponse(c, err);
      throw err;
    }
  }

  const validated = validateWithdrawal(body);
  if (!validated.ok) return c.json({ error: validated.error }, 400);
  const v = validated.value;

  try {
    const result = await sql.begin(async (tx) => {
      const [actor] = await tx<{ banned_at: Date | null; age_confirmed_at: Date | null }[]>`
        select banned_at, age_confirmed_at from users where telegram_id = ${telegramUser.id} for update
      `;
      if (idempotencyKey) {
        const [prior] = await tx<WithdrawalRequestRow[]>`
          select ${withdrawalColumns(tx)} from withdrawal_requests
          where user_id = ${telegramUser.id} and idempotency_key = ${idempotencyKey}
        `;
        if (prior) return { row: prior, replay: true };
      }
      if (actor?.banned_at) throw new RouteError(403, "account_suspended");
      if (!actor?.age_confirmed_at) throw new RouteError(403, "age_confirmation_required");
      const withdrawable = await loadWithdrawableBalance(tx, telegramUser.id);
      if (Number(withdrawable) < v.amountUsd) {
        throw new RouteError(402, "insufficient_balance");
      }
      const [row] = await tx<WithdrawalRequestRow[]>`
        insert into withdrawal_requests
          (user_id, amount_usd, method, destination, note, idempotency_key, currency, usd_held)
        values (${telegramUser.id}, ${v.amountUsd}, ${v.method}, ${v.destination}, ${v.note},
                ${idempotencyKey ?? null}, 'USD', ${v.amountUsd})
        returning ${withdrawalColumns(tx)}
      `;
      if (!row) throw new RouteError(500, "failed_to_create_withdrawal");
      await tx`
        insert into wallet_transactions (user_id, amount_usd, type, reference_id, metadata)
        values (${telegramUser.id}, ${-v.amountUsd}, 'withdrawal_hold', ${row.id},
                ${tx.json({ method: v.method, currency: "USD", usdHeld: v.amountUsd })})
      `;
      return { row, replay: false };
    });
    return c.json(
      { withdrawal: toWithdrawalResponse(result.row), idempotentReplay: result.replay },
      result.replay ? 200 : 201,
    );
  } catch (err) {
    if (err instanceof RouteError) return routeErrorResponse(c, err);
    throw err;
  }
});

function toWithdrawalResponse(row: WithdrawalRequestRow) {
  const amountRial = row.amount_rial ? Number(row.amount_rial) : null;
  return {
    id: row.id,
    amountUsd: Number(row.amount_usd),
    currency: row.currency ?? "USD",
    amountRial,
    amountToman: amountRial === null ? null : amountRial / 10,
    lockedRateTomanPerUsd: row.locked_rate_toman_per_usd
      ? Number(row.locked_rate_toman_per_usd)
      : null,
    usdHeld: row.usd_held ? Number(row.usd_held) : Number(row.amount_usd),
    method: row.method,
    destination: row.destination,
    note: row.note,
    status: row.status,
    reviewNote: row.review_note,
    createdAt: new Date(row.created_at).getTime(),
    reviewedAt: row.reviewed_at ? new Date(row.reviewed_at).getTime() : null,
  };
}

walletRoute.get("/withdrawals", requireAuth("read"), async (c) => {
  const page = parseWalletPage((k) => c.req.query(k));
  if (!page) return c.json({ error: "invalid_pagination" }, 400);
  const k = page.cursor;
  const sql = db(c);
  const rows = await sql<(WithdrawalRequestRow & { cursor_ts: string })[]>`
    select ${withdrawalColumns(sql)},
           to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_ts
    from withdrawal_requests
    where user_id = ${c.var.telegramUser.id}
      ${k ? sql`and (created_at, id) < (${k[0] as string}::timestamptz, ${k[1] as string}::uuid)` : sql``}
    order by created_at desc, id desc limit ${page.limit + 1}
  `;
  const { page: pageRows, nextCursor } = pageResult(rows, page.limit, (r) => [
    cursorTimestamp(r, r.created_at),
    r.id,
  ]);
  return c.json({ withdrawals: pageRows.map(toWithdrawalResponse), nextCursor });
});

// In-app notification inbox (Telegram delivery is via queue; see consumer.ts).
// Read-state is server-side (migration 0013 read_at): items carry read/readAt and
// the list response carries the total unreadCount for badges.
walletRoute.get("/notifications", requireAuth("read"), async (c) => {
  const page = parseWalletPage((k) => c.req.query(k));
  if (!page) return c.json({ error: "invalid_pagination" }, 400);
  const k = page.cursor;
  const sql = db(c);
  // Page + unread count are independent reads (item 30); notifications are
  // never cached (plan.md NEVER-cache list).
  const [rows, [unread]] = await Promise.all([
    sql<
      {
        id: string;
        type: string;
        title: string;
        body: string;
        status: string;
        metadata: Record<string, unknown>;
        read_at: Date | null;
        created_at: Date;
        cursor_ts: string;
      }[]
    >`
      select id, type, title, body, status, metadata, read_at, created_at,
             to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_ts
      from notifications
      where user_id = ${c.var.telegramUser.id}
        ${k ? sql`and (created_at, id) < (${k[0] as string}::timestamptz, ${k[1] as string}::uuid)` : sql``}
      order by created_at desc, id desc limit ${page.limit + 1}
    `,
    sql<{ count: string }[]>`
      select count(*) as count from notifications
      where user_id = ${c.var.telegramUser.id} and read_at is null
    `,
  ]);
  const { page: pageRows, nextCursor } = pageResult(rows, page.limit, (r) => [
    cursorTimestamp(r, r.created_at),
    r.id,
  ]);
  return c.json({
    notifications: pageRows.map((n) => ({
      id: n.id,
      type: n.type,
      title: n.title,
      body: n.body,
      status: n.status,
      metadata: n.metadata ?? {},
      read: n.read_at !== null,
      readAt: n.read_at ? new Date(n.read_at).getTime() : null,
      createdAt: new Date(n.created_at).getTime(),
    })),
    unreadCount: Number(unread?.count ?? 0),
    nextCursor,
  });
});

// POST /api/wallet/notifications/read-all -> { ok, markedCount, count, unreadCount: 0 }
// Owner-scoped; already-read rows keep their original read_at.
walletRoute.post("/notifications/read-all", requireAuth("write"), async (c) => {
  const parsedBody = await parseSchemaBody(c.req, EMPTY_BODY_SCHEMA, { allowEmpty: true });
  if (!parsedBody.ok) return c.json({ error: parsedBody.error, field: parsedBody.field }, 400);
  const sql = db(c);
  const marked = await sql<{ id: string }[]>`
    update notifications set read_at = now()
    where user_id = ${c.var.telegramUser.id} and read_at is null
    returning id
  `;
  return c.json({ ok: true, markedCount: marked.length, count: marked.length, unreadCount: 0 });
});

// POST /api/wallet/notifications/:id/read — owner-only, idempotent (first read_at
// is kept). Malformed id 400; other users' / missing notifications 404.
walletRoute.post("/notifications/:id/read", requireAuth("write"), async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "invalid_id" }, 400);
  const parsedBody = await parseSchemaBody(c.req, EMPTY_BODY_SCHEMA, { allowEmpty: true });
  if (!parsedBody.ok) return c.json({ error: parsedBody.error, field: parsedBody.field }, 400);
  const sql = db(c);
  const [row] = await sql<{ id: string; read_at: Date }[]>`
    update notifications set read_at = coalesce(read_at, now())
    where id = ${id} and user_id = ${c.var.telegramUser.id}
    returning id, read_at
  `;
  if (!row) return c.json({ error: "not_found" }, 404);
  const [unread] = await sql<{ count: string }[]>`
    select count(*) as count from notifications
    where user_id = ${c.var.telegramUser.id} and read_at is null
  `;
  return c.json({
    ok: true,
    id: row.id,
    read: true,
    readAt: new Date(row.read_at).getTime(),
    unreadCount: Number(unread?.count ?? 0),
  });
});
