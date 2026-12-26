import type { MiddlewareHandler } from "hono";
import type { Env } from "@/lib/env";

// Structured request logging: one JSON line per request with method, path (no query
// string), status, duration and a request id. Never logs headers, bodies, tokens,
// Telegram IDs or other PII. Set LOG_REQUESTS=0 to disable (default: on).
declare module "hono" {
  interface ContextVariableMap {
    requestId: string;
  }
}

export function requestLogger(): MiddlewareHandler<{ Bindings: Env }> {
  return async (c, next) => {
    const requestId = crypto.randomUUID();
    c.set("requestId", requestId);
    c.header("X-Request-Id", requestId);
    const started = Date.now();
    await next();
    if (process.env.LOG_REQUESTS === "0") return;
    console.log(
      JSON.stringify({
        ts: new Date().toISOString(),
        level: c.res.status >= 500 ? "error" : "info",
        msg: "request",
        requestId,
        method: c.req.method,
        path: c.req.path,
        status: c.res.status,
        durationMs: Date.now() - started,
      }),
    );
  };
}
