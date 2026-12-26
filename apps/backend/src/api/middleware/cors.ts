import { cors } from "hono/cors";
import type { MiddlewareHandler } from "hono";
import type { Env } from "@/lib/env";

// Separate Workers/subdomains per app; origins come from env. Miniapp needs DELETE for
// watchlist removal (audit P1: preflight previously blocked it).
export function miniappCors(): MiddlewareHandler<{ Bindings: Env }> {
  return async (c, next) => {
    if (c.req.path.startsWith("/api/admin/")) return next(); // adminCors handles it
    const middleware = cors({
      origin: c.env.MINIAPP_ORIGIN,
      allowHeaders: ["Content-Type", "Authorization", "Idempotency-Key"],
      allowMethods: ["GET", "POST", "DELETE"],
    });
    return middleware(c, next);
  };
}

export function adminCors(): MiddlewareHandler<{ Bindings: Env }> {
  return async (c, next) => {
    if (!c.req.path.startsWith("/admin/") && !c.req.path.startsWith("/api/admin/")) return next();
    const middleware = cors({
      origin: c.env.ADMIN_ORIGIN,
      allowHeaders: ["Content-Type", "Authorization", "Idempotency-Key"],
      allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    });
    return middleware(c, next);
  };
}
