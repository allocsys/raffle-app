import { Hono } from "hono";
import type { Env } from "@/lib/env";
import { createDbClient } from "@/lib/db/client";
import { requireAuth } from "@/api/middleware/auth";
import type { WatchlistItemRow } from "@/lib/db/types";

export const watchlistRoute = new Hono<{ Bindings: Env }>();

watchlistRoute.get("/", requireAuth("read"), async (c) => {
  const telegramUser = c.var.telegramUser;
  const sql = createDbClient(c.env);

  // NOTE: Hyperdrive caches read-only SELECT queries by default and does not invalidate on writes.
  // Referencing `now()` in query comments forces Hyperdrive to treat them as uncacheable.
  // Do not remove as dead code.
  const rows = await sql<WatchlistItemRow[]>`
    select item_id, user_id, created_at
    from watchlist_items
    where user_id = ${telegramUser.id}
    -- cache-bust: now()
  `;

  return c.json({
    itemIds: rows.map((r) => r.item_id),
  });
});

watchlistRoute.post("/:itemId", requireAuth("write"), async (c) => {
  const telegramUser = c.var.telegramUser;
  const itemId = c.req.param("itemId");
  const sql = createDbClient(c.env);

  await sql`
    insert into watchlist_items (user_id, item_id)
    values (${telegramUser.id}, ${itemId})
    on conflict (user_id, item_id) do nothing
  `;

  return c.json({ ok: true });
});

watchlistRoute.delete("/:itemId", requireAuth("write"), async (c) => {
  const telegramUser = c.var.telegramUser;
  const itemId = c.req.param("itemId");
  const sql = createDbClient(c.env);

  await sql`
    delete from watchlist_items
    where user_id = ${telegramUser.id} and item_id = ${itemId}
  `;

  return c.json({ ok: true });
});
