import { Hono } from "hono";
import type { Env } from "@/lib/env";
import { createDbClient } from "@/lib/db/client";
import type { WalletTransactionRow, WalletTopupRequestRow } from "@/lib/db/types";
import { requireAuth } from "@/api/middleware/auth";
import { getProvider } from "@/lib/payments/providers";

export const walletRoute = new Hono<{ Bindings: Env }>();

const FIRST_CHARGE_BONUS_PCT = 0.10; // Placeholder pending admin-configurable platform setting

// Balance is derived from the ledger, never stored (plan.md: "the existing wallet ledger
// doubles as the escrow record") — so this is always a sum, not a column read.
walletRoute.get("/", requireAuth("read"), async (c) => {
  const telegramUser = c.var.telegramUser;
  const sql = createDbClient(c.env);

  // `coalesce(sum(...), 0)` with no `group by`/`where` narrowing to zero rows always returns
  // exactly one row — `noUncheckedIndexedAccess` doesn't know that, hence the `?? "0"` fallback.
  // NOTE: Hyperdrive caches read-only SELECT queries by default and does not invalidate on writes,
  // risking stale data. `now()` below is a comment that forces Hyperdrive to treat this query
  // as uncacheable. Do not remove as dead code.
  const [balanceRow] = await sql<{ balance: string }[]>`
    select coalesce(sum(amount_usd), 0) as balance
    from wallet_transactions where user_id = ${telegramUser.id}
    -- cache-bust: now()
  `;
  const balance = balanceRow?.balance ?? "0";
  
  // NOTE: Hyperdrive caches read-only SELECT queries by default and does not invalidate on writes.
  // `now()` below is a comment that forces Hyperdrive to treat this query as uncacheable.
  // Do not remove as dead code.
  const transactions = await sql<(WalletTransactionRow & { item_title: string | null; item_ticket_price: string | null })[]>`
    select t.*, i.title as item_title, i.ticket_price_usd as item_ticket_price
    from wallet_transactions t
    left join items i on i.id = t.reference_id
    where t.user_id = ${telegramUser.id}
    order by t.created_at desc
    limit 50
    -- cache-bust: now()
  `;

  return c.json({
    balanceUsd: Number(balance),
    transactions: transactions.map((t) => {
      let quantity: number | undefined = undefined;
      if (t.type === "ticket_purchase" && t.item_ticket_price) {
        const price = Number(t.item_ticket_price);
        if (price > 0) {
          quantity = Math.round(Math.abs(Number(t.amount_usd)) / price);
        }
      }
      return {
        id: t.id,
        amountUsd: Number(t.amount_usd),
        type: t.type,
        createdAt: t.created_at.getTime(),
        itemTitle: t.item_title ?? undefined,
        quantity,
      };
    }),
  });
});

// POST /wallet/topup — initiates a new top-up request
walletRoute.post("/topup", requireAuth("write"), async (c) => {
  const telegramUser = c.var.telegramUser;
  const body = await c.req.json<{ method?: string; requestedAmount?: number; gateway?: string }>().catch(() => ({}));

  const method = body.method;
  if (!method || !["usdt", "bnb", "stars", "irr"].includes(method)) {
    return c.json({ error: "invalid_method" }, 400);
  }

  if (method === "irr") {
    if (!body.gateway || !["zarinpal", "idpay", "zibpay"].includes(body.gateway)) {
      return c.json({ error: "invalid_gateway" }, 400);
    }
  }

  const provider = getProvider(method, body.gateway);
  const reqData = provider.createRequest({
    userId: telegramUser.id,
    requestedAmount: body.requestedAmount,
    gateway: body.gateway,
  });

  const sql = createDbClient(c.env);
  const [row] = await sql<WalletTopupRequestRow[]>`
    insert into wallet_topup_requests (user_id, method, status, requested_amount, gateway, provider_ref, metadata)
    values (
      ${telegramUser.id},
      ${method},
      'pending',
      ${reqData.requestedAmount ?? null},
      ${body.gateway ?? null},
      ${reqData.providerRef ?? null},
      ${sql.json(reqData.clientDetails)}
    )
    returning *
  `;

  if (!row) {
    return c.json({ error: "failed_to_create_topup" }, 500);
  }

  await c.env.DRAW_QUEUE.send({
    type: "poll_payment_confirmation",
    topupRequestId: row.id,
  });

  return c.json({
    requestId: row.id,
    method: row.method,
    status: row.status,
    ...reqData.clientDetails,
  });
});

// GET /wallet/topup/:id — checks status of a top-up request
walletRoute.get("/topup/:id", requireAuth("read"), async (c) => {
  const telegramUser = c.var.telegramUser;
  const topupId = c.req.param("id");
  const sql = createDbClient(c.env);

  // Scoped to the authenticated user — must not leak other users' rows
  const [row] = await sql<WalletTopupRequestRow[]>`
    select * from wallet_topup_requests
    where id = ${topupId} and user_id = ${telegramUser.id}
    -- cache-bust: now()
  `;

  if (!row) {
    return c.json({ error: "not_found" }, 404);
  }

  let isFirstChargeBonus = false;
  let bonusAmountUsd = 0;

  if (row.status === "confirmed") {
    // Check whether this was the user's first-ever confirmed top-up
    const [priorTopups] = await sql<{ count: string }[]>`
      select count(*) as count
      from wallet_transactions
      where user_id = ${telegramUser.id}
        and type in ('topup_crypto', 'topup_stars', 'topup_irr')
        and created_at < ${row.confirmed_at ?? row.created_at}
      -- cache-bust: now()
    `;
    const count = Number(priorTopups?.count ?? "0");
    isFirstChargeBonus = count === 0;

    if (isFirstChargeBonus && row.amount_usd) {
      bonusAmountUsd = Number(row.amount_usd) * FIRST_CHARGE_BONUS_PCT;
    }
  }

  return c.json({
    id: row.id,
    method: row.method,
    status: row.status,
    amountUsd: row.amount_usd ? Number(row.amount_usd) : null,
    requestedAmount: row.requested_amount ? Number(row.requested_amount) : null,
    gateway: row.gateway,
    providerRef: row.provider_ref,
    createdAt: row.created_at.getTime(),
    confirmedAt: row.confirmed_at ? row.confirmed_at.getTime() : null,
    isFirstChargeBonus,
    bonusAmountUsd: isFirstChargeBonus ? bonusAmountUsd : undefined,
  });
});
