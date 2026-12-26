import { Hono } from "hono";
import type { Env } from "@/lib/env";
import { createDbClient } from "@/lib/db/client";
import type { WalletTopupRequestRow, WithdrawalRequestRow } from "@/lib/db/types";
import { requireAuth } from "@/api/middleware/auth";
import { createStarsInvoiceLink, STARS_INVOICE_TTL_MS } from "@/lib/payments/providers";
import {
  validateManualTopup,
  validateRialTopup,
  validateRialWithdrawal,
  validateStarsAmount,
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
import { isUuid, isValidIdempotencyKey, parseJsonBody } from "@/lib/http";
import { roundUsd } from "@/lib/economics";
import { dispatchOutbox, enqueueOutbox } from "@/lib/outbox";
import { fetchActivity, parseActivityQuery, toActivityResponse } from "@/api/routes/activity";

export const walletRoute = new Hono<{ Bindings: Env }>();

// GET /api/wallet — balance + ledger page. Accepts the activity pagination/filter
// params (type, direction, from, to, limit, cursor); response adds nextCursor.
walletRoute.get("/", requireAuth("read"), async (c) => {
  const telegramUser = c.var.telegramUser;
  const parsed = parseActivityQuery((k) => c.req.query(k));
  if (!parsed.ok) return c.json({ error: parsed.error }, 400);
  const sql = createDbClient(c.env);
  const [balanceRow] = await sql<{ balance: string }[]>`
    select coalesce(sum(amount_usd), 0) as balance
    from wallet_transactions where user_id = ${telegramUser.id}
    -- cache-bust: now()
  `;
  const { rows, nextCursor } = await fetchActivity(sql, telegramUser.id, parsed.value);
  return c.json({
    balanceUsd: Number(balanceRow?.balance ?? 0),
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
walletRoute.post("/topup", requireAuth("write"), async (c) => {
  const telegramUser = c.var.telegramUser;
  const body = await parseJsonBody<Record<string, unknown>>(c.req);
  if (!body) return c.json({ error: "invalid_json" }, 400);
  const method = typeof body.method === "string" ? body.method : "";
  const sql = createDbClient(c.env);

  if (method === "stars") {
    const amount = validateStarsAmount(body.amountStars ?? body.requestedAmount);
    if (!amount.ok) return c.json({ error: amount.error }, 400);
    const [rateRow] = await sql<{ stars_to_usd_rate: string }[]>`
      select stars_to_usd_rate from platform_settings where id = true
      -- cache-bust: now()
    `;
    if (!rateRow) return c.json({ error: "settings_not_seeded" }, 500);
    const quotedRate = Number(rateRow.stars_to_usd_rate);
    const quotedAmountUsd = roundUsd(amount.stars * quotedRate);
    const providerRef = `stars_${crypto.randomUUID()}`;
    const expiresAt = new Date(Date.now() + STARS_INVOICE_TTL_MS);

    const [row] = await sql<WalletTopupRequestRow[]>`
      insert into wallet_topup_requests
        (user_id, method, status, requested_amount, provider_ref, quoted_rate, quoted_amount_usd, expires_at)
      values (${telegramUser.id}, 'stars', 'pending', ${amount.stars}, ${providerRef},
              ${quotedRate}, ${quotedAmountUsd}, ${expiresAt})
      returning *
    `;
    if (!row) return c.json({ error: "failed_to_create_topup" }, 500);

    let invoiceUrl: string;
    try {
      invoiceUrl = await createStarsInvoiceLink({
        botToken: c.env.BOT_TOKEN,
        starsCount: amount.stars,
        payload: providerRef,
      });
    } catch (err) {
      await sql`update wallet_topup_requests set status = 'failed' where id = ${row.id}`;
      console.error("stars invoice failed", err);
      return c.json({ error: "invoice_creation_failed" }, 502);
    }

    // Bounded expiry polling via outbox/queue (never an infinite re-enqueue loop).
    await sql.begin(async (tx) => {
      await enqueueOutbox(tx, { type: "poll_payment_confirmation", topupRequestId: row.id });
    });
    await dispatchOutbox(sql, c.env).catch((err) => console.error("outbox dispatch", err));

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
      -- cache-bust: now()
    `;
    if (duplicate) return c.json({ error: "duplicate_receipt_reference" }, 409);
    let created: { row: WalletTopupRequestRow; quote: ReturnType<typeof quoteRialTopup> } | null =
      null;
    try {
      created = await sql.begin(async (tx) => {
        // Lock the settings row so the locked rate is the rate at submission,
        // serialized against an admin rate change.
        const [rateRow] = await tx<{ usd_to_toman_rate: string }[]>`
          select usd_to_toman_rate from platform_settings where id = true for update
        `;
        if (!rateRow) throw new RouteError(500, "settings_not_seeded");
        const rate = parseDecimalRate(rateRow.usd_to_toman_rate);
        if (!rate) throw new RouteError(500, "invalid_rate");
        const quote = quoteRialTopup(v.amountRial, rate);
        if (quote.usdCents <= 0n) throw new RouteError(400, "quoted_amount_too_small");
        if (quote.usdCents > MAX_USD_CENTS) throw new RouteError(400, "invalid_amount");
        const [row] = await tx<WalletTopupRequestRow[]>`
          insert into wallet_topup_requests
            (user_id, method, status, requested_amount, manual_method, reference_note,
             receipt_url, metadata, currency, amount_rial, locked_rate_toman_per_usd,
             quoted_amount_usd)
          values (${telegramUser.id}, 'manual', 'pending', null, 'irr',
                  ${v.reference}, ${v.receiptUrl},
                  ${tx.json(JSON.parse(JSON.stringify({ note: v.note })))},
                  'IRR', ${v.amountRial.toString()}, ${rate.text}, ${quote.usdText})
          returning *
        `;
        if (!row) throw new RouteError(500, "failed_to_create_topup");
        return { row, quote };
      });
    } catch (err) {
      if (err instanceof RouteError) return c.json({ error: err.code }, err.status);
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
    ["manual", "bank_transfer", "crypto", "crypto_usdt", "crypto_bnb", "other", "usdt", "bnb", "irr", "bank"].includes(method)
  ) {
    const validated = validateManualTopup(body, method === "manual" ? undefined : method);
    if (!validated.ok) return c.json({ error: validated.error }, 400);
    const v = validated.value;
    // Duplicate receipt references are blocked (same reference can't be claimed twice
    // while pending/confirmed; DB unique index backs this check).
    const [duplicate] = await sql<{ id: string }[]>`
      select id from wallet_topup_requests
      where method = 'manual' and reference_note = ${v.reference}
        and status in ('pending', 'confirmed')
      limit 1
      -- cache-bust: now()
    `;
    if (duplicate) return c.json({ error: "duplicate_receipt_reference" }, 409);
    let row: WalletTopupRequestRow | undefined;
    try {
      [row] = await sql<WalletTopupRequestRow[]>`
        insert into wallet_topup_requests
          (user_id, method, status, requested_amount, manual_method, reference_note, receipt_url, metadata)
        values (${telegramUser.id}, 'manual', 'pending', ${v.amountUsd}, ${v.manualMethod},
                ${v.reference}, ${v.receiptUrl},
                ${sql.json(JSON.parse(JSON.stringify({ note: typeof body.note === "string" ? body.note.slice(0, 500) : null })))})
        returning *
      `;
    } catch {
      return c.json({ error: "duplicate_receipt_reference" }, 409);
    }
    if (!row) return c.json({ error: "failed_to_create_topup" }, 500);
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
  const sql = createDbClient(c.env);
  const rows = await sql<WalletTopupRequestRow[]>`
    select * from wallet_topup_requests
    where user_id = ${c.var.telegramUser.id}
    order by created_at desc limit 50
    -- cache-bust: now()
  `;
  return c.json({ topups: rows.map(toTopupResponse) });
});

walletRoute.get("/topup/:id", requireAuth("read"), async (c) => {
  const topupId = c.req.param("id");
  if (!isUuid(topupId)) return c.json({ error: "invalid_id" }, 400);
  const sql = createDbClient(c.env);
  const [row] = await sql<WalletTopupRequestRow[]>`
    select * from wallet_topup_requests
    where id = ${topupId} and user_id = ${c.var.telegramUser.id}
    -- cache-bust: now()
  `;
  if (!row) return c.json({ error: "not_found" }, 404);

  let bonusAmountUsd = 0;
  if (row.status === "confirmed") {
    const [bonusRow] = await sql<{ amount_usd: string }[]>`
      select amount_usd from wallet_transactions
      where reference_id = ${row.id} and type = 'first_charge_bonus'
      -- cache-bust: now()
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
walletRoute.post("/withdrawals", requireAuth("write"), async (c) => {
  const telegramUser = c.var.telegramUser;
  const body = await parseJsonBody<Record<string, unknown>>(c.req);
  if (!body) return c.json({ error: "invalid_json" }, 400);
  const idempotencyKey = body.idempotencyKey ?? c.req.header("Idempotency-Key");
  if (idempotencyKey !== undefined && !isValidIdempotencyKey(idempotencyKey)) {
    return c.json({ error: "invalid_idempotency_key" }, 400);
  }
  const sql = createDbClient(c.env);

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
        await tx`select telegram_id from users where telegram_id = ${telegramUser.id} for update`;
        if (idempotencyKey) {
          const [prior] = await tx<WithdrawalRequestRow[]>`
            select * from withdrawal_requests
            where user_id = ${telegramUser.id} and idempotency_key = ${idempotencyKey}
          `;
          if (prior) return { row: prior, replay: true };
        }
        const [rateRow] = await tx<{ usd_to_toman_rate: string }[]>`
          select usd_to_toman_rate from platform_settings where id = true for update
        `;
        if (!rateRow) throw new RouteError(500, "settings_not_seeded");
        const rate = parseDecimalRate(rateRow.usd_to_toman_rate);
        if (!rate) throw new RouteError(500, "invalid_rate");
        const hold = holdRialWithdrawal(v.amountRial, rate);
        if (hold.usdCents > MAX_USD_CENTS) throw new RouteError(400, "invalid_amount");
        const [wallet] = await tx<{ balance: string }[]>`
          select coalesce(sum(amount_usd), 0) as balance
          from wallet_transactions where user_id = ${telegramUser.id}
        `;
        const balanceCents = wallet ? usdStringToCents(String(wallet.balance)) : null;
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
          returning *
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
      if (err instanceof RouteError) return c.json({ error: err.code }, err.status);
      throw err;
    }
  }

  const validated = validateWithdrawal(body);
  if (!validated.ok) return c.json({ error: validated.error }, 400);
  const v = validated.value;

  try {
    const result = await sql.begin(async (tx) => {
      await tx`select telegram_id from users where telegram_id = ${telegramUser.id} for update`;
      if (idempotencyKey) {
        const [prior] = await tx<WithdrawalRequestRow[]>`
          select * from withdrawal_requests
          where user_id = ${telegramUser.id} and idempotency_key = ${idempotencyKey}
        `;
        if (prior) return { row: prior, replay: true };
      }
      const [wallet] = await tx<{ balance: string }[]>`
        select coalesce(sum(amount_usd), 0) as balance
        from wallet_transactions where user_id = ${telegramUser.id}
      `;
      if (!wallet || Number(wallet.balance) < v.amountUsd) {
        throw new RouteError(402, "insufficient_balance");
      }
      const [row] = await tx<WithdrawalRequestRow[]>`
        insert into withdrawal_requests
          (user_id, amount_usd, method, destination, note, idempotency_key, currency, usd_held)
        values (${telegramUser.id}, ${v.amountUsd}, ${v.method}, ${v.destination}, ${v.note},
                ${idempotencyKey ?? null}, 'USD', ${v.amountUsd})
        returning *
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
    if (err instanceof RouteError) return c.json({ error: err.code }, err.status);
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
  const sql = createDbClient(c.env);
  const rows = await sql<WithdrawalRequestRow[]>`
    select * from withdrawal_requests
    where user_id = ${c.var.telegramUser.id}
    order by created_at desc limit 50
    -- cache-bust: now()
  `;
  return c.json({ withdrawals: rows.map(toWithdrawalResponse) });
});

// In-app notification inbox (Telegram delivery is via queue; see consumer.ts).
walletRoute.get("/notifications", requireAuth("read"), async (c) => {
  const sql = createDbClient(c.env);
  const rows = await sql<
    {
      id: string;
      type: string;
      title: string;
      body: string;
      status: string;
      metadata: Record<string, unknown>;
      created_at: Date;
    }[]
  >`
    select id, type, title, body, status, metadata, created_at from notifications
    where user_id = ${c.var.telegramUser.id}
    order by created_at desc limit 50
    -- cache-bust: now()
  `;
  return c.json({
    notifications: rows.map((n) => ({
      id: n.id,
      type: n.type,
      title: n.title,
      body: n.body,
      status: n.status,
      metadata: n.metadata ?? {},
      createdAt: new Date(n.created_at).getTime(),
    })),
  });
});

class RouteError extends Error {
  constructor(
    public status: 400 | 402 | 500,
    public code: string,
  ) {
    super(code);
  }
}
