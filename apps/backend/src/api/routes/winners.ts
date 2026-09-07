import { Hono } from "hono";
import type { Env } from "@/lib/env";
import { createDbClient } from "@/lib/db/client";

export const winnersRoute = new Hono<{ Bindings: Env }>();

interface WinnerRow {
  draw_id: string;
  item_id: string;
  item_title: string;
  item_image_url: string | null;
  item_value_usd: string;
  winning_ticket_number: number;
  winner_user_id: string;
  winner_username: string | null;
  winner_first_name: string | null;
  completed_at: Date | null;
}

winnersRoute.get("/", async (c) => {
  const limitParam = c.req.query("limit");
  let limit = 20;
  if (limitParam) {
    const parsed = parseInt(limitParam, 10);
    if (!isNaN(parsed) && parsed > 0) {
      limit = Math.min(parsed, 100);
    }
  }

  const sql = createDbClient(c.env);

  // Joins draws (status='completed') with items (for name, image, value) and users
  // (for winner display name). Ordered by draw completion time descending.
  // NOTE: Hyperdrive caches read-only SELECT queries by default and does not invalidate on writes.
  // Referencing `now()` in the query comment forces Hyperdrive to treat this query as uncacheable.
  // Do not remove as dead code.
  const winners = await sql<WinnerRow[]>`
    select
      d.id as draw_id,
      i.id as item_id,
      i.title as item_title,
      i.image_url as item_image_url,
      i.value_usd as item_value_usd,
      d.winning_ticket_number,
      d.winner_user_id,
      u.username as winner_username,
      u.first_name as winner_first_name,
      d.completed_at
    from draws d
    join items i on i.id = d.item_id
    left join users u on u.telegram_id = d.winner_user_id
    where d.status = 'completed'
    order by d.completed_at desc nulls last
    limit ${limit}
    -- cache-bust: now()
  `;

  return c.json({
    winners: winners.map((w) => {
      const displayName = w.winner_first_name
        ? w.winner_username
          ? `${w.winner_first_name} (@${w.winner_username})`
          : w.winner_first_name
        : w.winner_username
          ? `@${w.winner_username}`
          : `User ...${w.winner_user_id.slice(-4)}`;

      return {
        drawId: w.draw_id,
        itemId: w.item_id,
        itemTitle: w.item_title,
        itemImageUrl: w.item_image_url ?? undefined,
        itemValueUsd: Number(w.item_value_usd),
        winningTicketNumber: w.winning_ticket_number,
        winnerUserId: w.winner_user_id,
        winnerName: displayName,
        completedAt: w.completed_at ? w.completed_at.getTime() : undefined,
      };
    }),
  });
});
