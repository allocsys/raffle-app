import { Hono } from "hono";
import type { Env } from "@/lib/env";
import { createDbClient } from "@/lib/db/client";
import { requireAuth } from "@/api/middleware/auth";
import type { ItemRow } from "@/lib/db/types";
import { isUuid } from "@/lib/http";
import { toItemResponse } from "@/api/routes/items";

export const watchlistRoute = new Hono<{ Bindings: Env }>();

// Returns IDs plus full item objects (including paused/ended items, which the feed
// filter used to make disappear from the watchlist tab).
watchlistRoute.get("/", requireAuth("read"), async (c) => {
  const sql = createDbClient(c.env);
  const items = await sql<ItemRow[]>`
    select i.* from watchlist_items w
    join items i on i.id = w.item_id
    where w.user_id = ${c.var.telegramUser.id}
    order by w.created_at desc
    -- cache-bust: now()
  `;
  return c.json({ itemIds: items.map((i) => i.id), items: items.map(toItemResponse) });
});

watchlistRoute.post("/:itemId", requireAuth("write"), async (c) => {
  const itemId = c.req.param("itemId");
  if (!isUuid(itemId)) return c.json({ error: "invalid_id" }, 400);
  const sql = createDbClient(c.env);
  const [item] = await sql<{ id: string }[]>`select id from items where id = ${itemId}`;
  if (!item) return c.json({ error: "item_not_found" }, 404);
  await sql`
    insert into watchlist_items (user_id, item_id)
    values (${c.var.telegramUser.id}, ${itemId})
    on conflict (user_id, item_id) do nothing
  `;
  return c.json({ ok: true });
});

// CORS now allows DELETE (middleware/cors.ts).
watchlistRoute.delete("/:itemId", requireAuth("write"), async (c) => {
  const itemId = c.req.param("itemId");
  if (!isUuid(itemId)) return c.json({ error: "invalid_id" }, 400);
  const sql = createDbClient(c.env);
  await sql`
    delete from watchlist_items
    where user_id = ${c.var.telegramUser.id} and item_id = ${itemId}
  `;
  return c.json({ ok: true });
});
