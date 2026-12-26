import { serve } from "@hono/node-server";
import { app } from "@/index";
import { envFromProcess } from "@/lib/env";
import { setOutboxProcessor } from "@/lib/outbox";
import { checkDeadlines, processMessage } from "@/queues/consumer";

// Render entrypoint: one Node web service. The reconciler runs on an interval
// in-process (free tier: only while the service is awake; webhook/API traffic
// wakes it, and checkDeadlines also runs once at boot).
const env = envFromProcess();
setOutboxProcessor(processMessage);

const port = Number(process.env.PORT ?? 10000);
serve({ fetch: (req) => app.fetch(req, env), port }, (info) => {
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
setInterval(() => void reconcile(), 60_000);
