import { Hono } from "hono";
import { displayImageUrl } from "@/lib/channelMedia";
import type { AppEnv } from "@/lib/appEnv";
import { db } from "@/lib/db/client";
import { requireAuth } from "@/api/middleware/auth";
import { cursorTimestamp, isCursorTimestamp, pageResult, parsePageParams } from "@/lib/pagination";
import { sharedTtlCache } from "@/lib/ttlCache";
import {
  PRIVATE_SHORT_CACHE_CONTROL,
  WINNERS_CACHE_PREFIX,
  WINNERS_CACHE_TTL_MS,
  jsonWithEtag,
} from "@/lib/displayCache";

export const winnersRoute = new Hono<AppEnv>();

interface WinnerRow {
  draw_id: string;
  item_id: string;
  item_title: string;
  item_image_url: string | null;
  item_value_usd: string;
  winning_ticket_number: number;
  winner_username: string | null;
  winner_first_name: string | null;
  completed_at: Date | null;
  cursor_ts: string | null;
  sponsor_username: string | null;
  sponsor_title: string | null;
}

// Authenticated (audit P2) and never exposes winner Telegram IDs.
// GET /api/winners?limit=1..100&cursor= — newest first, cursor paginated.
// Item 14: 20s in-process TTL per (limit,cursor) page, invalidated when a
// draw resolves; HTTP private max-age=15 + ETag/If-None-Match.
winnersRoute.get("/", requireAuth("read"), async (c) => {
  const page = parsePageParams((k) => c.req.query(k), 20, 100);
  if (!page) return c.json({ error: "invalid_pagination" }, 400);
  const k = page.cursor;
  if (
    k &&
    !(k.length === 2 && (k[0] === null || isCursorTimestamp(k[0])) && typeof k[1] === "string")
  ) {
    return c.json({ error: "invalid_cursor" }, 400);
  }
  const limit = page.limit;
  const sql = db(c);
  const cacheKey = `${WINNERS_CACHE_PREFIX}${limit}:${k ? JSON.stringify(k) : ""}`;
  const winners = await sharedTtlCache.getOrLoad(
    cacheKey,
    WINNERS_CACHE_TTL_MS,
    () =>
      sql<WinnerRow[]>`
    select d.id as draw_id, i.id as item_id, i.title as item_title,
      i.image_url as item_image_url, i.value_usd as item_value_usd,
      d.winning_ticket_number, u.username as winner_username,
      u.first_name as winner_first_name, d.completed_at,
      to_char(d.completed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_ts,
      s.channel_username as sponsor_username, s.channel_title as sponsor_title
    from draws d
    join items i on i.id = d.item_id
    left join users u on u.telegram_id = d.winner_user_id
    left join sponsors s on s.id = i.sponsor_id
    where d.status = 'completed'
      ${
        k
          ? k[0] === null
            ? sql`and d.completed_at is null and d.id < ${k[1] as string}::uuid`
            : sql`and (d.completed_at is null
                or (d.completed_at, d.id) < (${k[0] as string}::timestamptz, ${k[1] as string}::uuid))`
          : sql``
      }
    order by d.completed_at desc nulls last, d.id desc
    limit ${limit + 1}
  `,
  );
  const { page: pageRows, nextCursor } = pageResult(winners, limit, (w) => [
    cursorTimestamp(w, w.completed_at),
    w.draw_id,
  ]);
  return jsonWithEtag(
    c,
    {
      winners: pageRows.map((w) => ({
        drawId: w.draw_id,
        itemId: w.item_id,
        itemTitle: w.item_title,
        itemImageUrl: displayImageUrl(w.item_image_url, w.sponsor_username) ?? undefined,
        itemValueUsd: Number(w.item_value_usd),
        winningTicketNumber: w.winning_ticket_number,
        winnerName: w.winner_first_name
          ? w.winner_username
            ? `${w.winner_first_name} (@${w.winner_username})`
            : w.winner_first_name
          : w.winner_username
            ? `@${w.winner_username}`
            : "Winner",
        completedAt: w.completed_at ? new Date(w.completed_at).getTime() : undefined,
        sponsor: w.sponsor_username
          ? { username: w.sponsor_username, channelTitle: w.sponsor_title }
          : null,
      })),
      nextCursor,
    },
    PRIVATE_SHORT_CACHE_CONTROL,
  );
});
