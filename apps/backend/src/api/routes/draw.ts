import { Hono } from "hono";
import type { Env } from "@/lib/env";
import { createDbClient } from "@/lib/db/client";
import { requireAuth } from "@/api/middleware/auth";
import { isUuid } from "@/lib/http";

export const drawRoute = new Hono<{ Bindings: Env }>();

interface DrawWithContextRow {
  status: "pending" | "completed" | "rerolled";
  winning_ticket_number: number | null;
  seed: string;
  seed_hash: string | null;
  transcript: Record<string, unknown> | null;
  item_title: string;
  total_tickets: number;
  tickets_sold: number;
  winner_username: string | null;
  winner_first_name: string | null;
}

// Seed + transcript are published for BOTH completed and rerolled draws (audit P0-6);
// no raw winner Telegram ID.
drawRoute.get("/:itemId/draw", requireAuth("read"), async (c) => {
  const itemId = c.req.param("itemId");
  if (!isUuid(itemId)) return c.json({ error: "invalid_id" }, 400);
  const sql = createDbClient(c.env);
  const [draw] = await sql<DrawWithContextRow[]>`
    select d.status, d.winning_ticket_number, d.seed, d.seed_hash, d.transcript,
      i.title as item_title, i.ticket_count as total_tickets, i.tickets_sold,
      u.username as winner_username, u.first_name as winner_first_name
    from draws d
    join items i on i.id = d.item_id
    left join users u on u.telegram_id = d.winner_user_id
    where d.item_id = ${itemId}
    -- cache-bust: now()
  `;
  if (!draw) return c.json({ error: "not_found" }, 404);
  const resolved = draw.status === "completed" || draw.status === "rerolled";
  return c.json({
    status: draw.status,
    itemTitle: draw.item_title,
    totalTickets: draw.total_tickets,
    ticketsSold: draw.tickets_sold,
    winningTicketNumber: draw.winning_ticket_number,
    winnerUsername: draw.winner_username,
    winnerFirstName: draw.winner_first_name,
    seed: resolved ? draw.seed : undefined,
    seedHash: draw.seed_hash,
    transcript: resolved ? draw.transcript : undefined,
  });
});
