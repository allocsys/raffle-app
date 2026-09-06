import { Hono } from "hono";
import type { Env } from "@/lib/env";
import { createDbClient } from "@/lib/db/client";
import { requireAuth } from "@/api/middleware/auth";

export const drawRoute = new Hono<{ Bindings: Env }>();

interface DrawWithContextRow {
  status: "pending" | "completed" | "rerolled";
  winning_ticket_number: number | null;
  winner_user_id: string | null;
  seed: string;
  item_title: string;
  total_tickets: number;
  winner_username: string | null;
  winner_first_name: string | null;
}

drawRoute.get("/:itemId/draw", requireAuth("read"), async (c) => {
  const sql = createDbClient(c.env);
  // Joins items (for a title/total-tickets the Draw screen needs to render context, not just
  // draw-internal fields) and users (for the winner's username/first_name -- a raw telegram_id
  // alone isn't renderable). left join on users since winner_user_id is null until a winner is
  // actually picked (status='pending').
  // NOTE: Hyperdrive caches read-only SELECT queries by default and does not invalidate on writes.
  // Referencing `now()` in the query comment forces Hyperdrive to treat this query as uncacheable.
  // Do not remove as dead code.
  const [draw] = await sql<DrawWithContextRow[]>`
    select
      d.status,
      d.winning_ticket_number,
      d.winner_user_id,
      d.seed,
      i.title as item_title,
      i.ticket_count as total_tickets,
      u.username as winner_username,
      u.first_name as winner_first_name
    from draws d
    join items i on i.id = d.item_id
    left join users u on u.telegram_id = d.winner_user_id
    where d.item_id = ${c.req.param("itemId")}
    -- cache-bust: now()
  `;
  if (!draw) return c.json({ error: "not_found" }, 404);

  return c.json({
    status: draw.status,
    itemTitle: draw.item_title,
    totalTickets: draw.total_tickets,
    winningTicketNumber: draw.winning_ticket_number,
    winnerUserId: draw.winner_user_id,
    winnerUsername: draw.winner_username,
    winnerFirstName: draw.winner_first_name,
    // Seed is exposed so a user can independently recompute and verify the draw (plan.md Trust
    // & Fairness — Draw screen has a "Verify this draw" action). The verification *algorithm*
    // itself depends on which randomness mechanism gets picked (still an open question).
    seed: draw.status === "completed" ? draw.seed : undefined,
  });
});
