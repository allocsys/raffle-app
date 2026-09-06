import { Hono } from "hono";
import type { Env } from "@/lib/env";
import { createDbClient } from "@/lib/db/client";
import type { WalletTransactionRow } from "@/lib/db/types";
import { requireAuth } from "@/api/middleware/auth";

export const walletRoute = new Hono<{ Bindings: Env }>();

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
