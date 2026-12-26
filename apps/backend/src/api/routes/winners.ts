import { Hono } from "hono";
import type { Env } from "@/lib/env";
import { createDbClient } from "@/lib/db/client";
import { requireAuth } from "@/api/middleware/auth";

export const winnersRoute = new Hono<{ Bindings: Env }>();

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
}

// Authenticated (audit P2) and never exposes winner Telegram IDs.
winnersRoute.get("/", requireAuth("read"), async (c) => {
  const parsed = parseInt(c.req.query("limit") ?? "", 10);
  const limit = Number.isNaN(parsed) || parsed <= 0 ? 20 : Math.min(parsed, 100);
  const sql = createDbClient(c.env);
  const winners = await sql<WinnerRow[]>`
    select d.id as draw_id, i.id as item_id, i.title as item_title,
      i.image_url as item_image_url, i.value_usd as item_value_usd,
      d.winning_ticket_number, u.username as winner_username,
      u.first_name as winner_first_name, d.completed_at
    from draws d
    join items i on i.id = d.item_id
    left join users u on u.telegram_id = d.winner_user_id
    where d.status = 'completed'
    order by d.completed_at desc nulls last
    limit ${limit}
    -- cache-bust: now()
  `;
  return c.json({
    winners: winners.map((w) => ({
      drawId: w.draw_id,
      itemId: w.item_id,
      itemTitle: w.item_title,
      itemImageUrl: w.item_image_url ?? undefined,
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
    })),
  });
});
