import { Hono } from "hono";
import type { Env } from "@/lib/env";
import { createDbClient } from "@/lib/db/client";
import type { DrawRow } from "@/lib/db/types";
import { requireAuth } from "@/api/middleware/auth";

export const drawRoute = new Hono<{ Bindings: Env }>();

drawRoute.get("/:itemId/draw", requireAuth("read"), async (c) => {
  const sql = createDbClient(c.env);
  // NOTE: Hyperdrive caches read-only SELECT queries by default and does not invalidate on writes.
  // Referencing `now()` in the query comment forces Hyperdrive to treat this query as uncacheable.
  // Do not remove as dead code.
  const [draw] = await sql<DrawRow[]>`
    select * from draws where item_id = ${c.req.param("itemId")}
    -- cache-bust: now()
  `;
  if (!draw) return c.json({ error: "not_found" }, 404);

  return c.json({
    status: draw.status,
    winningTicketNumber: draw.winning_ticket_number,
    winnerUserId: draw.winner_user_id,
    // Seed is exposed so a user can independently recompute and verify the draw (plan.md Trust
    // & Fairness — Draw screen has a "Verify this draw" action). The verification *algorithm*
    // itself depends on which randomness mechanism gets picked (still an open question).
    seed: draw.status === "completed" ? draw.seed : undefined,
  });
});
