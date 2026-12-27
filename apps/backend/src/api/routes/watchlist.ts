import { Hono } from "hono";
import type { AppEnv } from "@/lib/appEnv";
import { db } from "@/lib/db/client";
import { requireAuth } from "@/api/middleware/auth";
import type { ItemRow } from "@/lib/db/types";
import { itemColumns } from "@/lib/db/columns";
import { isUuid } from "@/lib/http";
import { EMPTY_BODY_SCHEMA, parseSchemaBody } from "@/lib/schema";
import { cursorTimestamp, isCursorTimestamp, pageResult, parsePageParams } from "@/lib/pagination";
import { toItemResponse } from "@/api/routes/items";

export const watchlistRoute = new Hono<AppEnv>();

/**
 * Per-user watchlist cap (item 23). GET's default page is the cap, so the
 * existing client contract (seed watchlistedIds from one GET) is
 * unchanged for every user at/under the cap; ?limit=&cursor= pages
 * explicitly and `nextCursor` is additive. Users already over the cap
 * (pre-cap data) keep their rows: re-adding an existing item stays
 * idempotent, adding a NEW item is 400 watchlist_full until they drop
 * below the cap.
 */
export const MAX_WATCHLIST_PER_USER = 200;

// Returns IDs plus full item objects (including paused/ended items, which the feed
// filter used to make disappear from the watchlist tab). Newest first,
// keyset cursor on (watchlist created_at, item_id) with microsecond
// precision (item 23). -> { itemIds, items, nextCursor }
watchlistRoute.get("/", requireAuth("read"), async (c) => {
  const page = parsePageParams(
    (k) => c.req.query(k),
    MAX_WATCHLIST_PER_USER,
    MAX_WATCHLIST_PER_USER,
  );
  if (!page) return c.json({ error: "invalid_pagination" }, 400);
  const k = page.cursor;
  if (k && !(k.length === 2 && isCursorTimestamp(k[0]) && isUuid(k[1] as string))) {
    return c.json({ error: "invalid_cursor" }, 400);
  }
  const sql = db(c);
  const rows = await sql<(ItemRow & { cursor_ts: string })[]>`
    select ${itemColumns(sql, "i")},
      (select s.channel_username from sponsors s where s.id = i.sponsor_id) as sponsor_channel,
           to_char(w.created_at at time zone 'UTC',
                   'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_ts
    from watchlist_items w
    join items i on i.id = w.item_id
    where w.user_id = ${c.var.telegramUser.id}
      ${k ? sql`and (w.created_at, w.item_id) < (${k[0] as string}::timestamptz, ${k[1] as string}::uuid)` : sql``}
    order by w.created_at desc, w.item_id desc
    limit ${page.limit + 1}
  `;
  const { page: items, nextCursor } = pageResult(rows, page.limit, (r) => [
    cursorTimestamp(r, r.created_at),
    r.id,
  ]);
  return c.json({
    itemIds: items.map((i) => i.id),
    items: items.map(toItemResponse),
    nextCursor,
  });
});

watchlistRoute.post("/:itemId", requireAuth("write"), async (c) => {
  const itemId = c.req.param("itemId");
  if (!isUuid(itemId)) return c.json({ error: "invalid_id" }, 400);
  const parsedBody = await parseSchemaBody(c.req, EMPTY_BODY_SCHEMA, { allowEmpty: true });
  if (!parsedBody.ok) return c.json({ error: parsedBody.error, field: parsedBody.field }, 400);
  const sql = db(c);
  const [item] = await sql<{ id: string }[]>`select id from items where id = ${itemId}`;
  if (!item) return c.json({ error: "item_not_found" }, 404);
  // Cap check + insert in one transaction under the user row lock, so
  // concurrent adds cannot both pass the cap. Re-adding an existing
  // item is idempotent even at/over the cap.
  const result = await sql.begin(async (tx) => {
    await tx`select telegram_id from users where telegram_id = ${c.var.telegramUser.id} for update`;
    const [existing] = await tx<{ item_id: string }[]>`
      select item_id from watchlist_items
      where user_id = ${c.var.telegramUser.id} and item_id = ${itemId}
    `;
    if (existing) return { ok: true as const };
    const [count] = await tx<{ n: string }[]>`
      select count(*) as n from watchlist_items where user_id = ${c.var.telegramUser.id}
    `;
    if (Number(count?.n ?? 0) >= MAX_WATCHLIST_PER_USER) {
      return { ok: false as const };
    }
    await tx`
      insert into watchlist_items (user_id, item_id)
      values (${c.var.telegramUser.id}, ${itemId})
      on conflict (user_id, item_id) do nothing
    `;
    return { ok: true as const };
  });
  if (!result.ok) {
    return c.json({ error: "watchlist_full", limit: MAX_WATCHLIST_PER_USER }, 400);
  }
  return c.json({ ok: true });
});

// CORS now allows DELETE (middleware/cors.ts).
watchlistRoute.delete("/:itemId", requireAuth("write"), async (c) => {
  const itemId = c.req.param("itemId");
  if (!isUuid(itemId)) return c.json({ error: "invalid_id" }, 400);
  const parsedBody = await parseSchemaBody(c.req, EMPTY_BODY_SCHEMA, { allowEmpty: true });
  if (!parsedBody.ok) return c.json({ error: parsedBody.error, field: parsedBody.field }, 400);
  const sql = db(c);
  await sql`
    delete from watchlist_items
    where user_id = ${c.var.telegramUser.id} and item_id = ${itemId}
  `;
  return c.json({ ok: true });
});
