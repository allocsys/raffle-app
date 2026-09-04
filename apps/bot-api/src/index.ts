import { Hono } from "hono";
import type { Env, DrawQueueMessage } from "@/lib/env";
import { createBotWebhookHandler } from "@/bot/bot";
import { handleQueueBatch } from "@/queues/consumer";
import { miniappCors } from "@/api/middleware/cors";
import { itemsRoute } from "@/api/routes/items";
import { ticketsRoute } from "@/api/routes/tickets";
import { walletRoute } from "@/api/routes/wallet";
import { referralRoute } from "@/api/routes/referral";
import { drawRoute } from "@/api/routes/draw";

const app = new Hono<{ Bindings: Env }>();

app.use("/api/*", miniappCors());

app.get("/healthz", (c) => c.text("ok"));

app.route("/api/items", itemsRoute);
app.route("/api/items", ticketsRoute); // POST /api/items/:itemId/tickets
app.route("/api/items", drawRoute); // GET  /api/items/:itemId/draw
app.route("/api/wallet", walletRoute);
app.route("/api/referral", referralRoute);

// Telegram calls this directly (not through the CORS-guarded /api/* prefix above) — it's a
// server-to-server webhook, not a browser request, so CORS doesn't apply.
app.post("/telegram/webhook", async (c) => createBotWebhookHandler(c.env)(c.req.raw));

export default {
  fetch: app.fetch,
  queue: (batch: MessageBatch<DrawQueueMessage>, env: Env) => handleQueueBatch(batch, env),
} satisfies ExportedHandler<Env, DrawQueueMessage>;
