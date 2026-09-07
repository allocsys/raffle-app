import { Hono } from "hono";
import type { Env, DrawQueueMessage } from "@/lib/env";
import { createBotWebhookHandler } from "@/bot/bot";
import { handleQueueBatch, checkDeadlines } from "@/queues/consumer";
import { miniappCors, adminCors } from "@/api/middleware/cors";
import { itemsRoute } from "@/api/routes/items";
import { ticketsRoute } from "@/api/routes/tickets";
import { walletRoute } from "@/api/routes/wallet";
import { referralRoute } from "@/api/routes/referral";
import { drawRoute } from "@/api/routes/draw";
import { outcomeRoute } from "@/api/routes/outcome";
import { adminAuthRoute } from "@/api/routes/adminAuth";
import { adminSettingsRoute } from "@/api/routes/adminSettings";
import { adminItemsRoute } from "@/api/routes/adminItems";
import { platformRateRoute } from "@/api/routes/platformRate";
import { winnersRoute } from "@/api/routes/winners";
import { watchlistRoute } from "@/api/routes/watchlist";

const app = new Hono<{ Bindings: Env }>();

app.use("/api/*", miniappCors());

// Admin Panel routes live under their own top-level /admin/* prefix (not /api/admin/*) so this
// never overlaps with the /api/* mount above — see the comment on adminCors() in
// src/api/middleware/cors.ts for why that separation matters, not just naming taste.
app.use("/admin/*", adminCors());
app.route("/admin/auth", adminAuthRoute);
app.route("/admin/settings", adminSettingsRoute);
app.route("/admin/items", adminItemsRoute);

app.get("/healthz", (c) => c.text("ok"));

app.route("/api/items", itemsRoute);
app.route("/api/items", ticketsRoute); // POST /api/items/:itemId/tickets
app.route("/api/items", drawRoute); // GET  /api/items/:itemId/draw
app.route("/api/items", outcomeRoute); // GET  /api/items/:itemId/outcome
app.route("/api/wallet", walletRoute);
app.route("/api/referral", referralRoute);
app.route("/api/settings/rate", platformRateRoute); // GET /api/settings/rate -- public USD->toman rate for the miniapp
app.route("/api/winners", winnersRoute);
app.route("/api/watchlist", watchlistRoute);

// Telegram calls this directly (not through the CORS-guarded /api/* prefix above) — it's a
// server-to-server webhook, not a browser request, so CORS doesn't apply.
app.post("/telegram/webhook", async (c) => createBotWebhookHandler(c.env)(c.req.raw));

export default {
  fetch: app.fetch,
  queue: (batch: MessageBatch<DrawQueueMessage>, env: Env) => handleQueueBatch(batch, env),
  // Cron trigger (see wrangler.toml [triggers]) -- the only thing that discovers items whose
  // deadline passed without a full sell-out (see checkDeadlines' comment in consumer.ts for why
  // this didn't exist before and what broke as a result).
  scheduled: (_event: ScheduledController, env: Env, ctx: ExecutionContext) => ctx.waitUntil(checkDeadlines(env)),
} satisfies ExportedHandler<Env, DrawQueueMessage>;
