import { serve } from "@hono/node-server";
import { app } from "@/index";
import { envFromProcess } from "@/lib/env";
import { setOutboxProcessor } from "@/lib/outbox";
import { checkDeadlines, processMessage } from "@/queues/consumer";
import { serveStatic } from "@/static";
import { Bot } from "grammy";

// Render entrypoint: one Node web service. The reconciler runs on an interval
// in-process (free tier: only while the service is awake; webhook/API traffic
// wakes it, and checkDeadlines also runs once at boot).
const env = envFromProcess();
setOutboxProcessor(processMessage);

const port = Number(process.env.PORT ?? 10000);
serve(
  {
    fetch: async (req) => (await serveStatic(req)) ?? app.fetch(req, env),
    port,
  },
  (info) => {
  console.log(`raffle backend listening on :${info.port}`);
});

let reconciling = false;
async function reconcile() {
  if (reconciling) return;
  reconciling = true;
  try {
    await checkDeadlines(env);
  } catch (err) {
    console.error("reconciler failed", err);
  } finally {
    reconciling = false;
  }
}
void reconcile();

// Point the bot menu button at this service (Mini App now served at / here).
// Best effort: a placeholder/invalid token must not block boot.
if (env.BOT_TOKEN && env.MINIAPP_ORIGIN.startsWith("https://")) {
  void new Bot(env.BOT_TOKEN).api
    .setChatMenuButton({
      menu_button: {
        type: "web_app",
        text: "Open Raffle",
        web_app: { url: env.MINIAPP_ORIGIN },
      },
    })
    .catch((err) => console.error("menu button update failed", err));
}
setInterval(() => void reconcile(), 60_000);
