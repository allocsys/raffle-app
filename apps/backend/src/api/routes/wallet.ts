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
  const [balanceRow] = await sql<{ balance: string }[]>`
    select coalesce(sum(amount_usd), 0) as balance
    from wallet_transactions where user_id = ${telegramUser.id}
  `;
  const balance = balanceRow?.balance ?? "0";
  const transactions = await sql<WalletTransactionRow[]>`
    select * from wallet_transactions
    where user_id = ${telegramUser.id}
    order by created_at desc
    limit 50
  `;

  return c.json({
    balanceUsd: Number(balance),
    transactions: transactions.map((t) => ({
      id: t.id,
      amountUsd: Number(t.amount_usd),
      type: t.type,
      createdAt: t.created_at.getTime(),
    })),
  });
});
