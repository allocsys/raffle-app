import { cors } from "hono/cors";
import type { MiddlewareHandler } from "hono";
import type { Env } from "@/lib/env";

// Frontend and backend are separate Workers on separate subdomains (plan.md Tech Stack — Mini
// App hosting/deployment topology), so every cross-origin call needs CORS. Origin is read from
// env rather than hardcoded so staging/production can point at different miniapp deployments
// without a code change.
export function miniappCors(): MiddlewareHandler<{ Bindings: Env }> {
  return async (c, next) => {
    const middleware = cors({
      origin: c.env.MINIAPP_ORIGIN,
      allowHeaders: ["Content-Type", "Authorization"],
      allowMethods: ["GET", "POST"],
    });
    return middleware(c, next);
  };
}
