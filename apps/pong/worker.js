// "pong": a cron-only Cloudflare Worker that keeps the free Render backend
// awake, so the in-process reconciler runs deadline draws and refunds on time.
export default {
  async scheduled(_event, env) {
    // Generous timeout: a cold start takes about a minute.
    const res = await fetch(env.TARGET_URL, { signal: AbortSignal.timeout(90_000) });
    // Throwing marks the invocation as failed in the Cloudflare dashboard.
    if (!res.ok) throw new Error(`ping failed: HTTP ${res.status}`);
    console.log("pong", res.status);
  },
};
