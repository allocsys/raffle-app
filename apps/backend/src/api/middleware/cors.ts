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

// Admin Panel is a separate Worker on its own subdomain (ADMIN_ORIGIN), mounted under a
// top-level /admin/* prefix distinct from /api/* (see src/index.ts) specifically so this
// middleware never runs on the same request as miniappCors() above — hono/cors sets
// Access-Control-Allow-Origin to whatever static string it's configured with, so if both
// middlewares matched the same path, whichever ran last would silently clobber the other's
// origin header. Broader HTTP methods than miniappCors since the admin panel does full CRUD
// (listings, settings, etc.), not just reads/creates.
export function adminCors(): MiddlewareHandler<{ Bindings: Env }> {
  return async (c, next) => {
    const middleware = cors({
      origin: c.env.ADMIN_ORIGIN,
      allowHeaders: ["Content-Type", "Authorization"],
      allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    });
    return middleware(c, next);
  };
}
