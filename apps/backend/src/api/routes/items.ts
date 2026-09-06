import { Hono } from "hono";
import type { Env } from "@/lib/env";
import { createDbClient } from "@/lib/db/client";
import type { ItemRow } from "@/lib/db/types";
import { requireAuth } from "@/api/middleware/auth";

export const itemsRoute = new Hono<{ Bindings: Env }>();

// Feed screen: open items, soonest-ending first so the urgency-driving countdown is meaningful.
itemsRoute.get("/", requireAuth("read"), async (c) => {
  const sql = createDbClient(c.env);
  // is_paused (migrations/0005_items_is_paused.sql) is a separate admin-override axis from
  // `status` -- a paused item is still status='open' (sales aren't otherwise resolved), so this
  // must be excluded explicitly or paused items would keep appearing (and being buyable) in the feed.
  //
  // NOTE: Hyperdrive caches read-only SELECT queries by default and does not invalidate on writes
  // elsewhere -- without the comment below, this exact query text getting cached means a newly
  // created (or newly paused/resolved) listing can silently fail to appear/disappear here for as
  // long as the cache entry lives, even though the row is correct in Postgres. Referencing now()
  // in a comment forces Hyperdrive to treat the query as uncacheable (see adminSettings.ts's
  // loadSettingsWithUpdaterName for the fuller explanation, and this file's own GET /:id below for
  // the same pattern already applied there). Do not remove.
  const items = await sql<ItemRow[]>`
    select * from items where status = 'open' and is_paused = false order by ends_at asc limit 50
    -- cache-bust: now()
  `;
  return c.json({ items: items.map(toItemResponse) });
});

// ItemDetail screen. Deliberately does NOT filter out paused items the way the feed does --
// someone who already has this item watchlisted/bookmarked should still be able to open it and
// see why it's unavailable, rather than getting a bare 404 that reads as "deleted". See
// toItemResponse's isPaused/status fields: the frontend is expected to render a paused state
// from those rather than a live-looking page that only fails once checkout is attempted.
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
  // isPaused/status are additive beyond that existing shape (ItemDetail-only concern -- see the
  // route comment above); harmless on feed responses since those rows are always
  // is_paused=false/status='open' by the feed's own WHERE clause.
  return {
    id: row.id,
    title: row.title,
    imageUrl: row.image_url ?? undefined,
    priceUsd: Number(row.ticket_price_usd),
    oddsDenominator: row.ticket_count,
    ticketsSold: row.tickets_sold,
    ticketsTotal: row.ticket_count,
    endsAt: row.ends_at.getTime(),
    isPaused: row.is_paused,
    status: row.status,
  };
}
