// Authenticated-default HTTP caching (item 14): every API response is
// no-store unless the route explicitly opts into a cacheable contract
// (payment-config public, winners/categories/rate private max-age=15 —
// see lib/displayCache.ts). This keeps balances, queues, auth/me and every
// other never-cache surface out of browser/proxy caches by default; a new
// route is safe until it deliberately sets Cache-Control itself.
import type { MiddlewareHandler } from "hono";
import type { Env } from "@/lib/env";
import { NO_STORE_CACHE_CONTROL } from "@/lib/displayCache";

export function defaultNoStore(): MiddlewareHandler<{ Bindings: Env }> {
  return async (c, next) => {
    await next();
    if (!c.res.headers.has("Cache-Control")) {
      c.res.headers.set("Cache-Control", NO_STORE_CACHE_CONTROL);
    }
  };
}
