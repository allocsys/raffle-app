import { serve } from "@hono/node-server";
import { app } from "@/index";
import { envFromProcess, parsePort } from "@/lib/env";
import { logger, reportError } from "@/lib/logger";
import { awaitInflightDispatches, setOutboxProcessor } from "@/lib/outbox";
import { closeDbClient, createDbClient } from "@/lib/db/client";
import { syncUsdRate } from "@/lib/usdRate";
import { syncTonDeposits } from "@/lib/payments/ton";
import { checkDeadlines, processMessage } from "@/queues/consumer";
import { Bot } from "grammy";
import { telegramFetch } from "@/lib/telegramDelivery";

// Render entrypoint: one Node web service. The reconciler runs on an interval
// in-process (free tier: only while the service is awake; webhook/API traffic
// wakes it, and checkDeadlines also runs once at boot).
const env = envFromProcess();
setOutboxProcessor(processMessage);

const port = parsePort(process.env.PORT); // item 21: validated, default 10000
const server = serve({ fetch: (req) => app.fetch(req, env), port }, (info) => {
  logger.info("listening", { port: info.port });
});

let reconciling: Promise<void> | null = null;
function reconcile(): Promise<void> {
  reconciling ??= (async () => {
    try {
      await checkDeadlines(env);
    } catch (err) {
      reportError(err, { msg: "reconciler_failed" }, env);
    } finally {
      reconciling = null;
    }
  })();
  return reconciling;
}
void reconcile();

// No-op unless the admin turned on the automatic USD rate.
function syncRate(): void {
  void syncUsdRate(createDbClient(env)).catch((err) =>
    reportError(err, { msg: "usd_rate_sync_failed" }, env),
  );
}
syncRate();
const rateTimer = setInterval(syncRate, 5 * 60_000);

// No-op unless TON_DEPOSIT_ADDRESS is set and a TON top-up is open.
let tonSyncing = false;
function syncTon(): void {
  if (tonSyncing) return;
  tonSyncing = true;
  void syncTonDeposits(createDbClient(env), env)
    .catch((err) => reportError(err, { msg: "ton_sync_failed" }, env))
    .finally(() => {
      tonSyncing = false;
    });
}
const tonTimer = setInterval(syncTon, 30_000);

// Point the bot menu button at the Mini App static service (MINIAPP_ORIGIN).
// Best effort: a placeholder/invalid token must not block boot.
if (env.BOT_TOKEN && env.MINIAPP_ORIGIN.startsWith("https://")) {
  void new Bot(env.BOT_TOKEN, { client: { fetch: telegramFetch, timeoutSeconds: 10 } }).api
    .setChatMenuButton({
      menu_button: {
        type: "web_app",
        text: "Open Spinlet",
        web_app: { url: env.MINIAPP_ORIGIN },
      },
    })
    .catch((err) => logger.error("menu_button_update_failed", { err }));
}
const reconcileTimer = setInterval(() => void reconcile(), 60_000);

// Graceful shutdown (item 10): on SIGTERM (Render deploy/stop) or SIGINT,
// stop accepting new connections, stop the reconciler interval, drain the
// in-flight reconciler tick + inline outbox dispatches within a bounded
// budget (the dispatch time budget is 25s; Render's grace period is ~30s,
// so drain <=20s), then close the Postgres pool with a 5s force timeout.
// Anything still pending afterwards is safe: outbox leases expire and the
// next boot's reconciler re-claims it. A second signal forces exit.
const SHUTDOWN_DRAIN_BUDGET_MS = 20_000;
let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) {
    logger.error("shutdown_forced", { signal });
    process.exit(1);
  }
  shuttingDown = true;
  logger.info("shutdown_draining", { signal, budgetMs: SHUTDOWN_DRAIN_BUDGET_MS });
  clearInterval(reconcileTimer);
  clearInterval(rateTimer);
  clearInterval(tonTimer);
  const deadline = Date.now() + SHUTDOWN_DRAIN_BUDGET_MS;
  const remaining = () => Math.max(0, deadline - Date.now());

  // Stop accepting; resolves when open connections finish. Bounded by the
  // same deadline so a hung keep-alive socket cannot block shutdown.
  const serverClosed = new Promise<void>((resolve) => server.close(() => resolve()));
  await Promise.race([serverClosed, new Promise((resolve) => setTimeout(resolve, remaining()))]);
  // Drain background work: current reconciler tick (incl. its dispatch
  // budget) and any fire-and-forget inline dispatches.
  if (reconciling) {
    await Promise.race([reconciling, new Promise((resolve) => setTimeout(resolve, remaining()))]);
  }
  await awaitInflightDispatches(remaining());
  await closeDbClient(5);
  logger.info("shutdown_complete");
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
