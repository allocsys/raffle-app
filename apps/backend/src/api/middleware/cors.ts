import { cors } from "hono/cors";
import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "@/lib/appEnv";

// Separate Workers/subdomains per app; origins come from env. Miniapp needs DELETE for
// watchlist removal (audit P1: preflight previously blocked it).
// Known app origins: current static service + previous URLs still cached in
// Telegram clients / old menu buttons. A stale origin otherwise passes
// preflight but the browser blocks the actual request (all pages error).
const KNOWN_APP_ORIGINS = [
  "https://raffle-app-8uts.onrender.com",
  "https://raffle-miniapp.onrender.com",
  "https://raffle-admin-y19o.onrender.com",
  "https://raffle-backend-3h3i.onrender.com",
];

export function miniappCors(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (c.req.path.startsWith("/api/admin/")) return next(); // adminCors handles it
    const middleware = cors({
      origin: [...new Set([c.env.MINIAPP_ORIGIN, c.env.ADMIN_ORIGIN, ...KNOWN_APP_ORIGINS])],
      allowHeaders: ["Content-Type", "Authorization", "Idempotency-Key"],
      allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    });
    return middleware(c, next);
  };
}

export function adminCors(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (!c.req.path.startsWith("/admin/") && !c.req.path.startsWith("/api/admin/")) return next();
    const middleware = cors({
      origin: [...new Set([c.env.ADMIN_ORIGIN, c.env.MINIAPP_ORIGIN, ...KNOWN_APP_ORIGINS])],
      allowHeaders: ["Content-Type", "Authorization", "Idempotency-Key"],
      allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    });
    return middleware(c, next);
  };
}
