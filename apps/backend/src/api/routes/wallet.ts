import { Hono } from "hono";
import type { Env } from "@/lib/env";
import { createDbClient } from "@/lib/db/client";
import type { WalletTransactionRow, WalletTopupRequestRow, WithdrawalRequestRow } from "@/lib/db/types";
import { requireAuth } from "@/api/middleware/auth";
import { createStarsInvoiceLink, STARS_INVOICE_TTL_MS } from "@/lib/payments/providers";
import {
  validateManualTopup,
  validateStarsAmount,
  validateWithdrawal,
} from "@/lib/payments/validation";
import { isUuid, isValidIdempotencyKey, parseJsonBody } from "@/lib/http";
import { roundUsd } from "@/lib/economics";
import { dispatchOutbox, enqueueOutbox } from "@/lib/outbox";

export const walletRoute = new Hono<{ Bindings: Env }>();

walletRoute.get("/", requireAuth("read"), async (c) => {
  const telegramUser = c.var.telegramUser;
  const sql = createDbClient(c.env);
  const [balanceRow] = await sql<{ balance: string }[]>`
    select coalesce(sum(amount_usd), 0) as balance
    from wallet_transactions where user_id = ${telegramUser.id}
    -- cache-bust: now()
  `;
  const transactions = await sql<
    (WalletTransactionRow & { item_title: string | null; item_ticket_price: string | null })[]
  >`
    select t.*, i.title as item_title, i.ticket_price_usd as item_ticket_price
    from wallet_transactions t
    left join items i on i.id = t.reference_id
    where t.user_id = ${telegramUser.id}
    order by t.created_at desc
    limit 50
    -- cache-bust: now()
  `;
  return c.json({
    balanceUsd: Number(balanceRow?.balance ?? 0),
    transactions: transactions.map((t) => {
      let quantity: number | undefined;
      if (t.type === "ticket_purchase") {
        const metaQty = (t.metadata as { quantity?: unknown })?.quantity;
        if (typeof metaQty === "number") quantity = metaQty;
        else if (t.item_ticket_price && Number(t.item_ticket_price) > 0) {
          quantity = Math.round(Math.abs(Number(t.amount_usd)) / Number(t.item_ticket_price));
        }
      }
      return {
        id: t.id,
        amountUsd: Number(t.amount_usd),
        type: t.type,
        createdAt: new Date(t.created_at).getTime(),
        itemTitle: t.item_title ?? undefined,
        quantity,
      };
    }),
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
  return {
    id: row.id,
    method: row.method,
    manualMethod: row.manual_method,
    status: row.status,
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
  const validated = validateWithdrawal(body);
  if (!validated.ok) return c.json({ error: validated.error }, 400);
  const idempotencyKey = body.idempotencyKey ?? c.req.header("Idempotency-Key");
  if (idempotencyKey !== undefined && !isValidIdempotencyKey(idempotencyKey)) {
    return c.json({ error: "invalid_idempotency_key" }, 400);
  }
  const v = validated.value;
  const sql = createDbClient(c.env);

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
        insert into withdrawal_requests (user_id, amount_usd, method, destination, note, idempotency_key)
        values (${telegramUser.id}, ${v.amountUsd}, ${v.method}, ${v.destination}, ${v.note},
                ${idempotencyKey ?? null})
        returning *
      `;
      if (!row) throw new RouteError(500, "failed_to_create_withdrawal");
      await tx`
        insert into wallet_transactions (user_id, amount_usd, type, reference_id, metadata)
        values (${telegramUser.id}, ${-v.amountUsd}, 'withdrawal_hold', ${row.id},
                ${tx.json({ method: v.method })})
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
  return {
    id: row.id,
    amountUsd: Number(row.amount_usd),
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
    { id: string; type: string; title: string; body: string; status: string; created_at: Date }[]
  >`
    select id, type, title, body, status, created_at from notifications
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
      createdAt: new Date(n.created_at).getTime(),
    })),
  });
});

class RouteError extends Error {
  constructor(
    public status: 402 | 500,
    public code: string,
  ) {
    super(code);
  }
}
