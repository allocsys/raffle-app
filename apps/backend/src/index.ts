import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { AppEnv } from "@/lib/appEnv";
import { createBotWebhookHandler } from "@/bot/bot";
import { miniappCors, adminCors } from "@/api/middleware/cors";
import { authRoute } from "@/api/routes/auth";
import { itemsRoute } from "@/api/routes/items";
import { ticketsRoute } from "@/api/routes/tickets";
import { walletRoute } from "@/api/routes/wallet";
import { kycRoute } from "@/api/routes/kyc";
import { referralRoute } from "@/api/routes/referral";
import { drawRoute } from "@/api/routes/draw";
import { outcomeRoute } from "@/api/routes/outcome";
import { adminAuthRoute } from "@/api/routes/adminAuth";
import { adminSettingsRoute } from "@/api/routes/adminSettings";
import { adminItemsRoute } from "@/api/routes/adminItems";
import {
  topupsQueueRoute,
  withdrawalsQueueRoute,
  kycQueueRoute,
  adminStatsRoute,
} from "@/api/routes/adminQueues";
import { platformRateRoute } from "@/api/routes/platformRate";
import { paymentConfigRoute } from "@/api/routes/paymentConfig";
import { winnersRoute } from "@/api/routes/winners";
import { watchlistRoute } from "@/api/routes/watchlist";
import { activityRoute } from "@/api/routes/activity";
import { adminUsersRoute } from "@/api/routes/adminUsers";
import { adminControlRoute } from "@/api/routes/adminControl";
import { sponsorRoute } from "@/api/routes/sponsor";
import { publicSponsorsRoute } from "@/api/routes/publicSponsors";
import { adminSponsorsRoute, adminCampaignsRoute } from "@/api/routes/adminSponsors";
import { adminAgentTokensRoute } from "@/api/routes/adminAgentTokens";
import { healthRoute } from "@/api/routes/health";
import { requestLogger } from "@/lib/logging";
import { errorEnvelope } from "@/lib/errors";
import { redactPath, reportError } from "@/lib/logger";
import { dbContext } from "@/lib/db/client";
import { defaultNoStore } from "@/api/middleware/cacheControl";

const app = new Hono<AppEnv>();

// Global error handling: unexpected failures are a clean 500 JSON (no stack/detail leak),
// unknown routes a JSON 404. Malformed JSON/UUIDs are handled as 400s in the routes.
app.onError((err, c) => {
  // Item 15: structured error tracking with requestId; the envelope
  // middleware adds message/requestId to the body below.
  c.set("errorReported", true);
  reportError(
    err,
    {
      msg: "unhandled_error",
      requestId: c.var.requestId,
      method: c.req.method,
      path: redactPath(c.req.path),
      status: 500,
    },
    c.env,
  );
  return c.json({ error: "internal_error" }, 500);
});
app.notFound((c) => c.json({ error: "not_found" }, 404));

app.use("*", requestLogger());
// Item 20: normalise every JSON error into {error,message,requestId,details?}.
app.use("*", errorEnvelope());
// Item 27: bind the shared DB client to the request context (db(c) helper).
app.use("*", dbContext());
// Item 14: authenticated/API default is Cache-Control: no-store; only
// routes that explicitly opt in (payment-config/winners/categories/rate)
// are cacheable. See lib/displayCache.ts for the contract.
app.use("*", defaultNoStore());
app.use("/api/*", miniappCors());
app.use("/admin/*", adminCors());
app.use("/api/admin/*", adminCors());
// Request-size cap (receipts/KYC documents are URLs, never uploads).
const limit = bodyLimit({
  maxSize: 64 * 1024,
  onError: (c) => c.json({ error: "payload_too_large" }, 413),
});
app.use("/api/*", async (c, next) => {
  if (c.req.path.startsWith("/api/kyc")) return next(); // larger limit below (documentDataUrl)
  if (c.req.path === "/api/admin/restore") return next(); // restoreLimit below
  return limit(c, next);
});
const restoreLimit = bodyLimit({
  maxSize: 20 * 1024 * 1024,
  onError: (c) => c.json({ error: "payload_too_large" }, 413),
});
app.use("/api/admin/restore", restoreLimit);
app.use("/admin/restore", restoreLimit);
app.use("/admin/*", async (c, next) => {
  if (c.req.path === "/admin/restore") return next();
  return limit(c, next);
});
const kycLimit = bodyLimit({
  maxSize: 3 * 1024 * 1024,
  onError: (c) => c.json({ error: "payload_too_large" }, 413),
});
app.use("/api/kyc", kycLimit);
app.use("/api/kyc/*", kycLimit);

app.route("/admin/auth", adminAuthRoute);
app.route("/admin/settings", adminSettingsRoute);
app.route("/admin/items", adminItemsRoute);
app.route("/admin/queues/topups", topupsQueueRoute);
app.route("/admin/queues/withdrawals", withdrawalsQueueRoute);
app.route("/admin/queues/kyc", kycQueueRoute);
app.route("/admin/stats", adminStatsRoute);
app.route("/admin/users", adminUsersRoute);
// Alias-mount review (item 27): KEEP both mounts. /admin/* is the original
// admin-panel surface and /api/admin/* is the Beta contract alias (note the
// queue paths differ: /admin/queues/topups vs /api/admin/topups). Removing
// either would break a live client for zero runtime saving — same handler
// objects, no duplicated logic. Revisit only with a client migration plan.
app.route("/api/admin/auth", adminAuthRoute);
app.route("/api/admin/settings", adminSettingsRoute);
app.route("/api/admin/items", adminItemsRoute);
app.route("/api/admin/topups", topupsQueueRoute);
app.route("/api/admin/withdrawals", withdrawalsQueueRoute);
app.route("/api/admin/kyc", kycQueueRoute);
app.route("/api/admin/stats", adminStatsRoute);
app.route("/api/admin/users", adminUsersRoute);
// Admin control: audit log, broadcast, CSV exports (same handlers both mounts).
app.route("/admin", adminControlRoute);
app.route("/api/admin", adminControlRoute);
// Raffle Hub admin queues (same handlers both mounts).
app.route("/admin/sponsors", adminSponsorsRoute);
app.route("/api/admin/sponsors", adminSponsorsRoute);
app.route("/admin/campaigns", adminCampaignsRoute);
app.route("/api/admin/campaigns", adminCampaignsRoute);
// Scoped agent-token management (admin JWT only; agents get 403 here).
app.route("/admin/agent-tokens", adminAgentTokensRoute);
app.route("/api/admin/agent-tokens", adminAgentTokensRoute);

app.get("/healthz", (c) => c.text("ok"));
app.route("/readyz", healthRoute);
app.route("/api/health", healthRoute);

app.route("/api/auth", authRoute); // POST /api/auth/session, GET /api/auth/me
app.route("/api/items", itemsRoute);
app.route("/api/items", ticketsRoute);
app.route("/api/items", drawRoute);
app.route("/api/items", outcomeRoute);
app.route("/api/wallet", walletRoute);
app.route("/api/kyc", kycRoute);
app.route("/api/referral", referralRoute);
app.route("/api/settings/rate", platformRateRoute);
app.route("/api/settings", paymentConfigRoute); // GET /api/settings/payment-config (public)
app.route("/api/winners", winnersRoute);
app.route("/api/watchlist", watchlistRoute);
app.route("/api/me", activityRoute); // tickets, activity, notification-preferences
app.route("/api/sponsor", sponsorRoute); // Raffle Hub sponsor hub
app.route("/api/sponsors", publicSponsorsRoute); // public sponsor profile + avatar proxy

// Telegram server-to-server webhook (secret_token validated; fails closed if unset).
app.post("/telegram/webhook", async (c) => createBotWebhookHandler(c.env)(c.req.raw));

export { app };
