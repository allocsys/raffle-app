import { Hono } from "hono";
import type { Env } from "@/lib/env";
import { createDbClient } from "@/lib/db/client";
import type { ItemRow } from "@/lib/db/types";
import { requireAuth } from "@/api/middleware/auth";
import { isUuid } from "@/lib/http";

export const itemsRoute = new Hono<{ Bindings: Env }>();

// Feed: open, unpaused, not-yet-ended items, soonest-ending first. Expired-but-still-open
// items no longer appear (audit P2); purchase also re-checks ends_at server-side.
itemsRoute.get("/", requireAuth("read"), async (c) => {
  const sql = createDbClient(c.env);
  const items = await sql<ItemRow[]>`
    select * from items
    where status = 'open' and is_paused = false and ends_at > now()
    order by ends_at asc limit 50
    -- cache-bust: now()
  `;
  return c.json({ items: items.map(toItemResponse) });
});

itemsRoute.get("/:id", requireAuth("read"), async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "invalid_id" }, 400);
  const sql = createDbClient(c.env);
  const [item] = await sql<ItemRow[]>`
    select * from items where id = ${id}
    -- cache-bust: now()
  `;
  if (!item) return c.json({ error: "not_found" }, 404);
  return c.json({ item: toItemResponse(item) });
});

export function toItemResponse(row: ItemRow) {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    imageUrl: row.image_url ?? undefined,
    valueUsd: Number(row.value_usd),
    priceUsd: Number(row.ticket_price_usd),
    ticketPriceUsd: Number(row.ticket_price_usd),
    oddsDenominator: row.ticket_count,
    ticketsSold: row.tickets_sold,
    ticketsTotal: row.ticket_count,
    // Required ticket COUNT for a deadline draw to proceed (canonical unit, migration 0009).
    rerollThreshold: row.reroll_threshold,
    // Commit-reveal: SHA-256(seed) published before sales close; seed revealed at draw.
    drawSeedHash: row.draw_seed_hash,
    endsAt: new Date(row.ends_at).getTime(),
    isPaused: row.is_paused,
    status: row.status,
  };
}
