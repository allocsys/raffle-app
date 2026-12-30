import { Hono } from "hono";
import { displayImageUrl } from "@/lib/channelMedia";
import type { AppEnv } from "@/lib/appEnv";
import { db, type DbClient } from "@/lib/db/client";
import type { ItemRow } from "@/lib/db/types";
import { itemColumns } from "@/lib/db/columns";
import { requireAuth } from "@/api/middleware/auth";
import { isUuid } from "@/lib/http";
import { EMPTY_BODY_SCHEMA, parseSchemaBody } from "@/lib/schema";
import { escapeLike, normalizeSlug, parseFeedQuery, type FeedSort } from "@/lib/discovery";
import {
  cursorTimestamp,
  isCursorTimestamp,
  isFiniteNumber,
  pageResult,
  parsePageParams,
} from "@/lib/pagination";
import { sharedTtlCache } from "@/lib/ttlCache";
import {
  CATEGORIES_CACHE_KEY,
  CATEGORIES_CACHE_TTL_MS,
  PRIVATE_SHORT_CACHE_CONTROL,
  jsonWithEtag,
} from "@/lib/displayCache";

export const itemsRoute = new Hono<AppEnv>();

type Sql = DbClient;

// Featured/pinned items sort first within every sort (featured_rank 0 before 1).
const ORDER_BY: Record<FeedSort, (sql: Sql) => ReturnType<Sql>> = {
  ending_soon: (sql) => sql`featured_rank asc, ends_at asc, id asc`,
  newest: (sql) => sql`featured_rank asc, created_at desc, id desc`,
  most_popular: (sql) => sql`featured_rank asc, tickets_sold desc, view_count desc, id desc`,
  price_asc: (sql) => sql`featured_rank asc, ticket_price_usd asc, id asc`,
  price_desc: (sql) => sql`featured_rank asc, ticket_price_usd desc, id desc`,
};

export interface SponsorBadge {
  channelTitle: string | null;
  username: string;
  avatarUrl: string | null;
  subscriberCount: number | null;
  campaignsRun: number;
  prizesPaidUsd: number;
}

export type ItemWithSponsorRow = ItemRow & {
  sponsor_badge: SponsorBadge | null;
  escrowed: boolean;
  /** Set by queries without the badge, for the image fallback. */
  sponsor_channel?: string | null;
};

/** Raffle Hub public sponsor badge + escrowed flag as scalar subqueries
 *  (no join ambiguity in feed queries; last verified identity is shown
 *  even if the channel later changes — scenario 16). */
export function sponsorBadgeColumns(sql: Sql) {
  return sql`
    (select jsonb_build_object(
       'channelTitle', s.channel_title,
       'username', s.channel_username,
       'avatarUrl', case when s.avatar_file_id is null and s.avatar_url is not null
         then s.avatar_url
         else '/api/sponsors/' || s.channel_username || '/avatar' end,
       'subscriberCount', s.subscriber_count,
       'campaignsRun', (select count(*) from campaigns c
                        where c.sponsor_id = s.id and c.status = 'settled'),
       'prizesPaidUsd', (select coalesce(sum(c.prize_value_usd), 0) from campaigns c
                         where c.sponsor_id = s.id and c.status = 'settled')
     ) from sponsors s where s.id = items.sponsor_id) as sponsor_badge,
    exists (select 1 from campaigns c
            where c.id = items.campaign_id
              and c.escrow_status in ('locked', 'paid_out', 'held')) as escrowed
  `;
}

type FeedRow = ItemWithSponsorRow & {
  featured_rank: number;
  cursor_ts_ends: string;
  cursor_ts_created: string;
};

function cursorKey(sort: FeedSort, row: FeedRow): unknown[] {
  const rank = Number(row.featured_rank);
  switch (sort) {
    case "ending_soon":
      return [rank, cursorTimestamp({ cursor_ts: row.cursor_ts_ends }, row.ends_at), row.id];
    case "newest":
      return [rank, cursorTimestamp({ cursor_ts: row.cursor_ts_created }, row.created_at), row.id];
    case "most_popular":
      // view_count is bigint: keep its exact text, never a JS number.
      return [rank, row.tickets_sold, String(row.view_count), row.id];
    case "price_asc":
    case "price_desc":
      // ticket_price_usd is numeric: keep its exact decimal text.
      return [rank, String(row.ticket_price_usd), row.id];
  }
}

function validCursor(sort: FeedSort, k: unknown[]): boolean {
  if (
    !isFiniteNumber(k[0]) ||
    typeof k[k.length - 1] !== "string" ||
    !isUuid(k[k.length - 1] as string)
  ) {
    return false;
  }
  switch (sort) {
    case "ending_soon":
    case "newest":
      return k.length === 3 && isCursorTimestamp(k[1]);
    case "most_popular":
      // k[2] exact bigint text (legacy numeric cursors still accepted).
      return (
        k.length === 4 &&
        isFiniteNumber(k[1]) &&
        (isFiniteNumber(k[2]) || (typeof k[2] === "string" && /^\d+$/.test(k[2])))
      );
    case "price_asc":
    case "price_desc":
      // k[1] exact decimal text (legacy numeric cursors still accepted).
      return (
        k.length === 3 &&
        (isFiniteNumber(k[1]) || (typeof k[1] === "string" && /^\d+(?:\.\d+)?$/.test(k[1])))
      );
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
            < (${k[1] as number}, ${String(k[2])}::bigint, ${k[3] as string}::uuid)))`;
    case "price_asc":
      return sql`and ((case when is_featured then 0 else 1 end), ticket_price_usd, id)
        > (${rank}, ${String(k[1])}::numeric, ${k[2] as string}::uuid)`;
    case "price_desc":
      return sql`and ((case when is_featured then 0 else 1 end) > ${rank}
        or ((case when is_featured then 0 else 1 end) = ${rank} and (ticket_price_usd, id)
            < (${String(k[1])}::numeric, ${k[2] as string}::uuid)))`;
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
  const { q, category, tag, featuredOnly, sponsored, sort } = parsed.value;
  if (page.cursor && !validCursor(sort, page.cursor)) {
    return c.json({ error: "invalid_cursor" }, 400);
  }

  const sql = db(c);
  const pattern = q ? `%${escapeLike(q)}%` : null;
  const qSlug = q ? normalizeSlug(q) : null;
  const rows = await sql<FeedRow[]>`
    select ${itemColumns(sql)}, ${sponsorBadgeColumns(sql)},
      case when is_featured then 0 else 1 end as featured_rank,
      to_char(ends_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_ts_ends,
      to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_ts_created
    from items
    where status = 'open' and is_paused = false and ends_at > now()
      and (starts_at is null or starts_at <= now())
      ${featuredOnly ? sql`and is_featured = true` : sql``}
      ${sponsored === true ? sql`and sponsor_id is not null` : sponsored === false ? sql`and sponsor_id is null` : sql``}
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
  `;
  const { page: items, nextCursor } = pageResult(rows, page.limit, (r) => cursorKey(sort, r));
  return c.json({ items: items.map(toItemResponse), nextCursor });
});

// GET /api/items/categories — live category/tag facets with counts for filter UI.
// Item 14: 45s in-process TTL, invalidated on any admin item write (and on
// draw resolution); HTTP private max-age=15 + ETag/If-None-Match.
itemsRoute.get("/categories", requireAuth("read"), async (c) => {
  const sql = db(c);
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
      group by category order by count desc, category asc limit 100
    `,
        sql<{ tag: string; count: string }[]>`
      select tag, count(*) as count from items, unnest(tags) as tag
      where status = 'open' and is_paused = false and ends_at > now()
        and (starts_at is null or starts_at <= now())
      group by tag order by count desc, tag asc limit 100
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
  const sql = db(c);
  const [item] = await sql<ItemWithSponsorRow[]>`
    select ${itemColumns(sql)}, ${sponsorBadgeColumns(sql)} from items where id = ${id}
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
  const parsedBody = await parseSchemaBody(c.req, EMPTY_BODY_SCHEMA, { allowEmpty: true });
  if (!parsedBody.ok) return c.json({ error: parsedBody.error, field: parsedBody.field }, 400);
  const sql = db(c);
  // Item 25 insert-first: no SELECT ... FOR UPDATE on the item row, so
  // concurrent viewers no longer serialize on it. The item_views insert
  // is the claim (unique per item+user+day); only the claimer increments
  // the counter, atomically. INSERT..SELECT keeps the unknown-item 404
  // (no source row -> no insert -> fall through to the existence check).
  const inserted = await sql<{ item_id: string }[]>`
    insert into item_views (item_id, user_id)
    select id, ${c.var.telegramUser.id} from items where id = ${id}
    on conflict (item_id, user_id, viewed_on) do nothing
    returning item_id
  `;
  if (inserted.length > 0) {
    const [updated] = await sql<{ view_count: string }[]>`
      update items set view_count = view_count + 1 where id = ${id} returning view_count
    `;
    if (!updated) return c.json({ error: "not_found" }, 404); // deleted mid-request
    return c.json({ viewCount: Number(updated.view_count), counted: true });
  }
  const [item] = await sql<{ view_count: string }[]>`
    select view_count from items where id = ${id}
  `;
  const result = item ? { viewCount: Number(item.view_count), counted: false } : null;
  if (!result) return c.json({ error: "not_found" }, 404);
  return c.json(result);
});

export function toItemResponse(row: ItemRow & Partial<ItemWithSponsorRow>) {
  const startsAt = row.starts_at ? new Date(row.starts_at).getTime() : null;
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    imageUrl:
      displayImageUrl(row.image_url, row.sponsor_badge?.username ?? row.sponsor_channel) ??
      undefined,
    category: row.category,
    tags: row.tags ?? [],
    isFeatured: row.is_featured ?? false,
    viewCount: Number(row.view_count ?? 0),
    startsAt,
    hasStarted: startsAt === null || startsAt <= Date.now(),
    valueUsd: Number(row.value_usd),
    priceUsd: Number(row.ticket_price_usd),
    ticketPriceUsd: Number(row.ticket_price_usd),
    // Null for raffles created before the fixed toman price.
    ticketPriceToman: row.ticket_price_toman ?? null,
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
    // Raffle Hub: sponsored campaign badge + escrow guarantee flag.
    // Platform items: sponsor null, escrowed false.
    sponsor: row.sponsor_badge
      ? {
          channelTitle: row.sponsor_badge.channelTitle,
          username: row.sponsor_badge.username,
          avatarUrl: row.sponsor_badge.avatarUrl,
          subscriberCount:
            row.sponsor_badge.subscriberCount === null
              ? null
              : Number(row.sponsor_badge.subscriberCount),
          campaignsRun: Number(row.sponsor_badge.campaignsRun ?? 0),
          prizesPaidUsd: Number(row.sponsor_badge.prizesPaidUsd ?? 0),
        }
      : null,
    escrowed: row.escrowed ?? false,
    campaignId: row.campaign_id ?? null,
  };
}
