import { Hono } from "hono";
import type { Env } from "@/lib/env";
import { createDbClient } from "@/lib/db/client";
import { requireAuth } from "@/api/middleware/auth";
import { isUuid } from "@/lib/http";

export const outcomeRoute = new Hono<{ Bindings: Env }>();

interface ItemForOutcomeRow {
  status: "open" | "drawing" | "sold_out" | "completed" | "rerolled" | "refunded";
  ticket_count: number;
  tickets_sold: number;
  reroll_threshold: number;
}

// Outcome screen (refund/reroll variants only -- a fully completed draw is Draw.tsx's job via
// GET /:itemId/draw). Unified into one endpoint that branches on item.status rather than two
// separate ones, because the two variants are still genuinely different shapes under the hood: a
// refunded item never gets a `draws` row at all (draws.status CHECK constraint excludes
// 'refunded' -- see consumer.ts's refundItem, which only ever writes items.status + a grouped
// wallet_transactions row), so there's no single joined query that serves both variants the way
// draw.ts's query does for completed/rerolled. This handler does two structurally different
// per-branch lookups instead of pretending there's one shared query underneath.
outcomeRoute.get("/:itemId/outcome", requireAuth("read"), async (c) => {
  const telegramUser = c.var.telegramUser;
  const sql = createDbClient(c.env);
  const itemId = c.req.param("itemId");
  if (!isUuid(itemId)) return c.json({ error: "invalid_id" }, 400);

  // NOTE: Hyperdrive caches read-only SELECT queries by default and does not invalidate on writes.
  // Referencing `now()` in the query comment forces Hyperdrive to treat this query as uncacheable.
  // Do not remove as dead code.
  const [item] = await sql<ItemForOutcomeRow[]>`
    select status, ticket_count, tickets_sold, reroll_threshold
    from items where id = ${itemId}
    -- cache-bust: now()
  `;
  if (!item) return c.json({ error: "not_found" }, 404);

  if (item.status === "refunded") {
    // yourTickets comes from this user's own purchase rows; refundUsd is read back from the
    // wallet_transactions ledger rather than recomputed as yourTickets * ticket_price_usd --
    // consumer.ts's refundItem is the sole source of truth for what was actually paid out
    // (grouped per user, summed across their tickets), so this stays honest to the ledger even
    // if pricing logic changes later.
    const [row] = await sql<{ your_tickets: string; refund_usd: string }[]>`
      select
        (select count(*) from tickets where item_id = ${itemId} and user_id = ${telegramUser.id}) as your_tickets,
        (select coalesce(sum(amount_usd), 0) from wallet_transactions
          where user_id = ${telegramUser.id} and type = 'refund' and reference_id = ${itemId}) as refund_usd
      -- cache-bust: now()
    `;
    return c.json({
      variant: "refund" as const,
      yourTickets: Number(row?.your_tickets ?? 0),
      refundUsd: Number(row?.refund_usd ?? 0),
      ticketsSold: item.tickets_sold,
      ticketsNeeded: item.reroll_threshold,
    });
  }

  if (item.status === "rerolled") {
    // originalOddsDenominator/newOddsDenominator both come straight off the item row.
    // items.tickets_sold is never modified again once a reroll resolves -- consumer.ts's
    // drawWinner only ever updates items.status on the reroll/complete path -- so it's already an
    // accurate, cheap snapshot of the smaller reroll pool; no need for a fresh COUNT(tickets).
    const [row] = await sql<{ your_tickets: string }[]>`
      select count(*) as your_tickets from tickets where item_id = ${itemId} and user_id = ${telegramUser.id}
      -- cache-bust: now()
    `;
    return c.json({
      variant: "reroll" as const,
      yourTickets: Number(row?.your_tickets ?? 0),
      originalOddsDenominator: item.ticket_count,
      newOddsDenominator: item.tickets_sold,
    });
  }

  // Item exists but hasn't resolved to a refund/reroll outcome (open/drawing/sold_out/completed)
  // -- a completed draw belongs on Draw.tsx (GET /:itemId/draw), not here.
  return c.json({ error: "no_outcome" }, 404);
});
