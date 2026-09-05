import { Hono } from "hono";
import type { Env } from "@/lib/env";
import { createDbClient } from "@/lib/db/client";
import type { ItemRow } from "@/lib/db/types";
import { requireAuth } from "@/api/middleware/auth";

export const ticketsRoute = new Hono<{ Bindings: Env }>();

interface BuyTicketsBody {
  quantity: number;
}

// Buys `quantity` tickets for an item, debiting the wallet ledger and inserting one row per
// ticket. Uses `select ... for update` to lock the item row for the duration of the
// transaction (plan.md Concurrency control) so two concurrent buyers can't both read
// `tickets_sold = ticket_count - 1` and oversell the last ticket — the row lock serializes them.
ticketsRoute.post("/:itemId/tickets", requireAuth("write"), async (c) => {
  const telegramUser = c.var.telegramUser;
  const itemId = c.req.param("itemId");
  const body = await c.req.json<BuyTicketsBody>();

  if (!Number.isInteger(body.quantity) || body.quantity < 1) {
    return c.json({ error: "invalid_quantity" }, 400);
  }

  const sql = createDbClient(c.env);

  try {
    const result = await sql.begin(async (tx) => {
      const [item] = await tx<ItemRow[]>`
        select * from items where id = ${itemId} for update
      `;
      if (!item) throw new RouteError(404, "item_not_found");
      if (item.status !== "open") throw new RouteError(409, "item_not_open");
      // is_paused (migrations/0005_items_is_paused.sql) is a separate admin-override axis from
      // `status` -- a paused item is still status='open', so it needs its own check here or an
      // admin pausing a listing wouldn't actually stop purchases.
      if (item.is_paused) throw new RouteError(409, "item_paused");

      const remaining = item.ticket_count - item.tickets_sold;
      if (body.quantity > remaining) throw new RouteError(409, "not_enough_tickets_remaining");

      const ticketPriceUsd = Number(item.ticket_price_usd);
      const totalCostUsd = ticketPriceUsd * body.quantity;

      const [wallet] = await tx<{ balance: string }[]>`
        select coalesce(sum(amount_usd), 0) as balance
        from wallet_transactions where user_id = ${telegramUser.id}
      `;
      if (!wallet || Number(wallet.balance) < totalCostUsd) {
        throw new RouteError(402, "insufficient_balance");
      }

      const startNumber = item.tickets_sold + 1;
      const ticketNumbers = Array.from({ length: body.quantity }, (_, i) => startNumber + i);

      await tx`
        insert into tickets ${tx(
          ticketNumbers.map((ticketNumber) => ({
            item_id: itemId,
            user_id: telegramUser.id,
            ticket_number: ticketNumber,
          })),
        )}
      `;

      const [updatedItem] = await tx<ItemRow[]>`
        update items
        set tickets_sold = tickets_sold + ${body.quantity},
            status = case when tickets_sold + ${body.quantity} >= ticket_count then 'sold_out' else status end
        where id = ${itemId}
        returning *
      `;

      await tx`
        insert into wallet_transactions (user_id, amount_usd, type, reference_id)
        values (${telegramUser.id}, ${-totalCostUsd}, 'ticket_purchase', ${itemId})
      `;

      return { ticketNumbers, item: updatedItem };
    });

    // A newly sold-out item needs its draw executed — enqueued outside the DB transaction so a
    // slow queue send never holds the row lock open (plan.md: Queues for draw execution).
    if (result.item?.status === "sold_out") {
      await c.env.DRAW_QUEUE.send({ type: "execute_draw", itemId });
    }

    return c.json({ ticketNumbers: result.ticketNumbers }, 201);
  } catch (err) {
    if (err instanceof RouteError) return c.json({ error: err.code }, err.status);
    throw err;
  }
});

class RouteError extends Error {
  constructor(
    public status: 400 | 402 | 404 | 409,
    public code: string,
  ) {
    super(code);
  }
}
