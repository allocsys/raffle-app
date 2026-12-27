import { Hono } from "hono";
import type { Env } from "@/lib/env";
import { createDbClient } from "@/lib/db/client";
import type { ItemRow } from "@/lib/db/types";
import { requireAuth } from "@/api/middleware/auth";
import { isUuid, isValidIdempotencyKey, parseJsonBody } from "@/lib/http";
import { roundUsd } from "@/lib/economics";
import { dispatchOutboxSoon, enqueueOutbox } from "@/lib/outbox";
import { checkTicketSpendLimit, type LimitBreach } from "@/lib/limits";
import { ticketBuyLimiter } from "@/lib/auth/rateLimit";
import { rateLimit } from "@/api/middleware/rateLimit";

export const ticketsRoute = new Hono<{ Bindings: Env }>();

const MAX_QUANTITY_PER_PURCHASE = 1000;

/**
 * POST /api/items/:itemId/tickets { quantity, idempotencyKey }
 * (Idempotency-Key header also accepted; one of the two is REQUIRED.)
 *
 * Concurrency (audit P0-4): locks the USER row first, then the item row — a consistent
 * lock order everywhere money moves — so concurrent purchases on different items can't
 * both spend the same balance, and the item lock still prevents overselling.
 * Replay with the same idempotency key returns the original ticket numbers with
 * `idempotentReplay: true` instead of buying twice. Sold-out draw jobs go through the
 * transactional outbox, so a queue-send failure can't strand the draw (audit P1).
 * KYC status deliberately does NOT block buying (manual KYC is optional).
 */
ticketsRoute.post(
  "/:itemId/tickets",
  requireAuth("write"),
  // Item 6: buys bounded per user+IP (60/min); idempotency/balance/lock
  // semantics inside are unchanged.
  rateLimit({ scope: "ticket-buy", limiter: ticketBuyLimiter, key: "userIp" }),
  async (c) => {
  const telegramUser = c.var.telegramUser;
  const itemId = c.req.param("itemId");
  if (!isUuid(itemId)) return c.json({ error: "invalid_id" }, 400);
  const body = await parseJsonBody<{ quantity?: unknown; idempotencyKey?: unknown }>(c.req);
  if (!body) return c.json({ error: "invalid_json" }, 400);

  const quantity = Number(body.quantity);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY_PER_PURCHASE) {
    return c.json({ error: "invalid_quantity" }, 400);
  }
  const idempotencyKey = body.idempotencyKey ?? c.req.header("Idempotency-Key");
  if (!isValidIdempotencyKey(idempotencyKey)) {
    return c.json(
      { error: "idempotency_key_required", message: "Send a client-generated idempotencyKey (8-128 chars)." },
      400,
    );
  }

  const sql = createDbClient(c.env);
  try {
    const result = await sql.begin(async (tx) => {
      const [buyer] = await tx<{ banned_at: Date | null }[]>`
        select banned_at from users where telegram_id = ${telegramUser.id} for update
      `;

      const [prior] = await tx<{ reference_id: string | null; metadata: Record<string, unknown> }[]>`
        select reference_id, metadata from wallet_transactions
        where user_id = ${telegramUser.id} and idempotency_key = ${idempotencyKey}
      `;
      if (prior) {
        if (prior.reference_id !== itemId || prior.metadata?.quantity !== quantity) {
          throw new RouteError(409, "idempotency_key_reused_with_different_request");
        }
        return {
          ticketNumbers: (prior.metadata.ticketNumbers as number[]) ?? [],
          replay: true,
          soldOut: false,
        };
      }

      // Banned users cannot buy (403 account_suspended); an idempotent replay
      // above still returns the original purchase. Reads are unaffected.
      if (buyer?.banned_at) throw new RouteError(403, "account_suspended");
      const [item] = await tx<ItemRow[]>`select * from items where id = ${itemId} for update`;
      if (!item) throw new RouteError(404, "item_not_found");
      if (item.status !== "open") throw new RouteError(409, "item_not_open");
      if (item.is_paused) throw new RouteError(409, "item_paused");
      if (item.starts_at && new Date(item.starts_at).getTime() > Date.now()) {
        throw new RouteError(409, "item_not_started");
      }
      if (new Date(item.ends_at).getTime() <= Date.now()) throw new RouteError(409, "item_ended");

      const remaining = item.ticket_count - item.tickets_sold;
      if (quantity > remaining) throw new RouteError(409, "not_enough_tickets_remaining");

      const totalCostUsd = roundUsd(Number(item.ticket_price_usd) * quantity);
      // Responsible-play daily ticket-spend limit (user row already locked above,
      // so concurrent purchases serialize against the same usage figure).
      const breach = await checkTicketSpendLimit(tx, telegramUser.id, totalCostUsd);
      if (breach) throw new RouteError(403, breach.error, breach);
      const [wallet] = await tx<{ balance: string }[]>`
        select coalesce(sum(amount_usd), 0) as balance
        from wallet_transactions where user_id = ${telegramUser.id}
      `;
      if (!wallet || Number(wallet.balance) < totalCostUsd) {
        throw new RouteError(402, "insufficient_balance");
      }

      const startNumber = item.tickets_sold + 1;
      const ticketNumbers = Array.from({ length: quantity }, (_, i) => startNumber + i);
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
        set tickets_sold = tickets_sold + ${quantity},
            status = case when tickets_sold + ${quantity} >= ticket_count then 'sold_out' else status end
        where id = ${itemId}
        returning *
      `;
      await tx`
        insert into wallet_transactions (user_id, amount_usd, type, reference_id, idempotency_key, metadata)
        values (${telegramUser.id}, ${-totalCostUsd}, 'ticket_purchase', ${itemId}, ${idempotencyKey},
                ${tx.json({ quantity, ticketNumbers, totalCostUsd })})
      `;
      const soldOut = updatedItem?.status === "sold_out";
      if (soldOut) await enqueueOutbox(tx, { type: "execute_draw", itemId });
      return { ticketNumbers, replay: false, soldOut, totalCostUsd };
    });

    if (result.soldOut) {
      // Best-effort immediate dispatch; reconciler cron retries if this fails.
      dispatchOutboxSoon(sql, c.env);
    }
    return c.json(
      {
        ticketNumbers: result.ticketNumbers,
        totalCostUsd: result.totalCostUsd,
        idempotentReplay: result.replay,
      },
      result.replay ? 200 : 201,
    );
  } catch (err) {
    if (err instanceof RouteError) {
      return c.json(
        err.limit
          ? {
              error: err.limit.error,
              limitUsd: err.limit.limitUsd,
              usedTodayUsd: err.limit.usedTodayUsd,
              remainingUsd: err.limit.remainingUsd,
              resetsAt: err.limit.resetsAt,
            }
          : { error: err.code },
        err.status,
      );
    }
      throw err;
    }
  },
);

class RouteError extends Error {
  constructor(
    public status: 400 | 402 | 403 | 404 | 409,
    public code: string,
    public limit?: LimitBreach,
  ) {
    super(code);
  }
}
