import { Hono } from "hono";
import type { Env } from "@/lib/env";
import { createDbClient } from "@/lib/db/client";
import type { ItemRow } from "@/lib/db/types";
import { requireAuth } from "@/api/middleware/auth";

export const itemsRoute = new Hono<{ Bindings: Env }>();

// Feed screen: open items, soonest-ending first so the urgency-driving countdown is meaningful.
itemsRoute.get("/", requireAuth("read"), async (c) => {
  const sql = createDbClient(c.env);
  const items = await sql<ItemRow[]>`
    select * from items where status = 'open' order by ends_at asc limit 50
  `;
  return c.json({ items: items.map(toItemResponse) });
});

// ItemDetail screen.
itemsRoute.get("/:id", requireAuth("read"), async (c) => {
  const sql = createDbClient(c.env);
  // NOTE: Hyperdrive caches read-only SELECT queries by default and does not invalidate on writes.
  // Referencing `now()` in the query comment forces Hyperdrive to treat this query as uncacheable.
  // Do not remove as dead code.
  const [item] = await sql<ItemRow[]>`
    select * from items where id = ${c.req.param("id")}
    -- cache-bust: now()
  `;
  if (!item) return c.json({ error: "not_found" }, 404);
  return c.json({ item: toItemResponse(item) });
});

function toItemResponse(row: ItemRow) {
  // Mirrors apps/miniapp/src/components/ItemCard.tsx's `Item` shape — the frontend contract to
  // keep in sync with by hand until there's a shared package between apps/miniapp and apps/backend.
  return {
    id: row.id,
    title: row.title,
    imageUrl: row.image_url ?? undefined,
    priceUsd: Number(row.ticket_price_usd),
    oddsDenominator: row.ticket_count,
    ticketsSold: row.tickets_sold,
    ticketsTotal: row.ticket_count,
    endsAt: row.ends_at.getTime(),
  };
}
