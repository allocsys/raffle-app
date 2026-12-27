import { Hono } from "hono";
import type { Env } from "@/lib/env";
import { createDbClient } from "@/lib/db/client";
import type { ItemRow } from "@/lib/db/types";
import { requireAuth } from "@/api/middleware/auth";
import { isUuid } from "@/lib/http";
import { escapeLike, normalizeSlug, parseFeedQuery, type FeedSort } from "@/lib/discovery";
import { isFiniteNumber, isIsoDateString, pageResult, parsePageParams } from "@/lib/pagination";
import { sharedTtlCache } from "@/lib/ttlCache";
import {
  CATEGORIES_CACHE_KEY,
  CATEGORIES_CACHE_TTL_MS,
  PRIVATE_SHORT_CACHE_CONTROL,
  jsonWithEtag,
} from "@/lib/displayCache";

export const itemsRoute = new Hono<{ Bindings: Env }>();

type Sql = ReturnType<typeof createDbClient>;

// Featured/pinned items sort first within every sort (featured_rank 0 before 1).
const ORDER_BY: Record<FeedSort, (sql: Sql) => ReturnType<Sql>> = {
  ending_soon: (sql) => sql`featured_rank asc, ends_at asc, id asc`,
  newest: (sql) => sql`featured_rank asc, created_at desc, id desc`,
  most_popular: (sql) => sql`featured_rank asc, tickets_sold desc, view_count desc, id desc`,
  price_asc: (sql) => sql`featured_rank asc, ticket_price_usd asc, id asc`,
  price_desc: (sql) => sql`featured_rank asc, ticket_price_usd desc, id desc`,
};

function cursorKey(sort: FeedSort, row: ItemRow & { featured_rank: number }): unknown[] {
  const rank = Number(row.featured_rank);
  switch (sort) {
    case "ending_soon":
      return [rank, new Date(row.ends_at).toISOString(), row.id];
    case "newest":
      return [rank, new Date(row.created_at).toISOString(), row.id];
    case "most_popular":
      return [rank, row.tickets_sold, Number(row.view_count), row.id];
    case "price_asc":
    case "price_desc":
      return [rank, Number(row.ticket_price_usd), row.id];
  }
}

function validCursor(sort: FeedSort, k: unknown[]): boolean {
  if (!isFiniteNumber(k[0]) || typeof k[k.length - 1] !== "string" || !isUuid(k[k.length - 1] as string)) {
    return false;
  }
  switch (sort) {
    case "ending_soon":
    case "newest":
      return k.length === 3 && isIsoDateString(k[1]);
    case "most_popular":
      return k.length === 4 && isFiniteNumber(k[1]) && isFiniteNumber(k[2]);
    case "price_asc":
    case "price_desc":
      return k.length === 3 && isFiniteNumber(k[1]);
  }
}

// Keyset condition: rows strictly after the cursor in the sort order.
function cursorCondition(sql: Sql, sort: FeedSort, k: unknown[]) {
  const rank = k[0] as number;
  switch (sort) {
    case "ending_soon":
      return sql`and ((case when is_featured then 0 else 1 end), ends_at, id) > (${rank}, ${k[1] as string}::timestamptz, ${k[2] as string}::uuid)`;
    case "newest":
      return sql`and ((case when is_featured then 0 else 1 end) > ${rank}
        or ((case when is_featured then 0 else 1 end) = ${rank} and (created_at, id) < (${k[1] as string}::timestamptz, ${k[2] as string}::uuid)))`;
    case "most_popular":
      return sql`and ((case when is_featured then 0 else 1 end) > ${rank}
        or ((case when is_featured then 0 else 1 end) = ${rank} and (tickets_sold, view_count, id)
            < (${k[1] as number}, ${k[2] as number}, ${k[3] as string}::uuid)))`;
    case "price_asc":
      return sql`and ((case when is_featured then 0 else 1 end), ticket_price_usd, id)
        > (${rank}, ${k[1] as number}::numeric, ${k[2] as string}::uuid)`;
    case "price_desc":
      return sql`and ((case when is_featured then 0 else 1 end) > ${rank}
        or ((case when is_featured then 0 else 1 end) = ${rank} and (ticket_price_usd, id)
            < (${k[1] as number}::numeric, ${k[2] as string}::uuid)))`;
  }
}

/**
 * GET /api/items — discovery feed.
 * Query: q (search title/description/category/tags), category, tag, featured=true,
 * sort=ending_soon|newest|most_popular|price_asc|price_desc (default ending_soon;
 * featured/pinned first within every sort), limit (1-100, default 20), cursor.
 * Only live items: open, unpaused, started (starts_at null/past), not ended.
 * Response: { items, nextCursor }.
 */
itemsRoute.get("/", requireAuth("read"), async (c) => {
  const parsed = parseFeedQuery((k) => c.req.query(k));
  if (!parsed.ok) return c.json({ error: parsed.error }, 400);
  const page = parsePageParams((k) => c.req.query(k), 20, 100);
  if (!page) return c.json({ error: "invalid_pagination" }, 400);
  const { q, category, tag, featuredOnly, sort } = parsed.value;
  if (page.cursor && !validCursor(sort, page.cursor)) {
    return c.json({ error: "invalid_cursor" }, 400);
  }

  const sql = createDbClient(c.env);
  const pattern = q ? `%${escapeLike(q)}%` : null;
  const qSlug = q ? normalizeSlug(q) : null;
  const rows = await sql<(ItemRow & { featured_rank: number })[]>`
    select *, case when is_featured then 0 else 1 end as featured_rank
    from items
    where status = 'open' and is_paused = false and ends_at > now()
      and (starts_at is null or starts_at <= now())
      ${featuredOnly ? sql`and is_featured = true` : sql``}
      ${category ? sql`and category = ${category}` : sql``}
      ${tag ? sql`and tags @> array[${tag}]::text[]` : sql``}
      ${
        pattern
          ? sql`and (title ilike ${pattern} escape '\\' or description ilike ${pattern} escape '\\'
                or coalesce(category, '') ilike ${pattern} escape '\\'
                ${qSlug ? sql`or tags @> array[${qSlug}]::text[]` : sql``})`
          : sql``
      }
      ${page.cursor ? cursorCondition(sql, sort, page.cursor) : sql``}
    order by ${ORDER_BY[sort](sql)}
    limit ${page.limit + 1}
    -- cache-bust: now()
  `;
  const { page: items, nextCursor } = pageResult(rows, page.limit, (r) => cursorKey(sort, r));
  return c.json({ items: items.map(toItemResponse), nextCursor });
});

// GET /api/items/categories — live category/tag facets with counts for filter UI.
// Item 14: 45s in-process TTL, invalidated on any admin item write (and on
// draw resolution); HTTP private max-age=15 + ETag/If-None-Match.
itemsRoute.get("/categories", requireAuth("read"), async (c) => {
  const sql = createDbClient(c.env);
  const body = await sharedTtlCache.getOrLoad(
    CATEGORIES_CACHE_KEY,
    CATEGORIES_CACHE_TTL_MS,
    async () => {
      // Independent facet reads in parallel (item 30).
      const [categories, tags] = await Promise.all([
    sql<{ category: string; count: string }[]>`
      select category, count(*) as count from items
      where status = 'open' and is_paused = false and ends_at > now()
        and (starts_at is null or starts_at <= now()) and category is not null
      group by category order by count desc, category asc
      -- cache-bust: now()
    `,
    sql<{ tag: string; count: string }[]>`
      select tag, count(*) as count from items, unnest(tags) as tag
      where status = 'open' and is_paused = false and ends_at > now()
        and (starts_at is null or starts_at <= now())
      group by tag order by count desc, tag asc limit 100
      -- cache-bust: now()
    `,
  ]);
      return {
        categories: categories.map((r) => ({ category: r.category, count: Number(r.count) })),
        tags: tags.map((r) => ({ tag: r.tag, count: Number(r.count) })),
      };
    },
  );
  return jsonWithEtag(c, body, PRIVATE_SHORT_CACHE_CONTROL);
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

/**
 * POST /api/items/:id/view — popularity signal, deduped to one counted view per
 * user per item per UTC day (refresh spam can't inflate it). Response:
 * { viewCount, counted } where counted=false means today's view already counted.
 */
itemsRoute.post("/:id/view", requireAuth("write"), async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "invalid_id" }, 400);
  const sql = createDbClient(c.env);
  const result = await sql.begin(async (tx) => {
    const [item] = await tx<{ id: string; view_count: string }[]>`
      select id, view_count from items where id = ${id} for update
    `;
    if (!item) return null;
    const inserted = await tx<{ item_id: string }[]>`
      insert into item_views (item_id, user_id)
      values (${id}, ${c.var.telegramUser.id})
      on conflict (item_id, user_id, viewed_on) do nothing
      returning item_id
    `;
    if (inserted.length === 0) return { viewCount: Number(item.view_count), counted: false };
    const [updated] = await tx<{ view_count: string }[]>`
      update items set view_count = view_count + 1 where id = ${id} returning view_count
    `;
    return { viewCount: Number(updated?.view_count ?? item.view_count), counted: true };
  });
  if (!result) return c.json({ error: "not_found" }, 404);
  return c.json(result);
});

export function toItemResponse(row: ItemRow) {
  const startsAt = row.starts_at ? new Date(row.starts_at).getTime() : null;
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    imageUrl: row.image_url ?? undefined,
    category: row.category,
    tags: row.tags ?? [],
    isFeatured: row.is_featured ?? false,
    viewCount: Number(row.view_count ?? 0),
    startsAt,
    hasStarted: startsAt === null || startsAt <= Date.now(),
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
