// "ping": a cron-only Cloudflare Worker that keeps the free Render backend
// awake, so the in-process reconciler runs deadline draws and refunds on time.
export default {
  async scheduled(_event, env) {
    // Pause switch: set PAUSED = "true" (dashboard > raffle-ping >
    // Settings > Variables, or wrangler.jsonc vars + redeploy) to stop
    // pinging and let the Render backend sleep. Any other value = on.
    if (env.PAUSED === "true") {
      console.log("ping paused");
      return;
    }
    // Generous timeout: a cold start takes about a minute.
    const res = await fetch(env.TARGET_URL, { signal: AbortSignal.timeout(90_000) });
    // Throwing marks the invocation as failed in the Cloudflare dashboard.
    if (!res.ok) throw new Error(`ping failed: HTTP ${res.status}`);
    console.log("ping", res.status);
  },
};
