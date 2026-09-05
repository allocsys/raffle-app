import type { MiddlewareHandler } from "hono";
import type { Env } from "@/lib/env";
import { verifyAdminToken, type AdminJwtPayload } from "@/lib/auth/adminJwt";

declare module "hono" {
  interface ContextVariableMap {
    admin: AdminJwtPayload;
  }
}

// Deliberately separate from requireAuth (apps/backend/src/api/middleware/auth.ts), which
// validates Telegram `initData` for Mini App end-users -- admin identity is a username-or-email
// + password session, not a Telegram identity (plan.md: "admin access shouldn't ride on a
// Telegram identity"). Expects `Authorization: Bearer <jwt>`.
export function requireAdminAuth(): MiddlewareHandler<{ Bindings: Env }> {
  return async (c, next) => {
    const header = c.req.header("Authorization");
    const token = header?.startsWith("Bearer ") ? header.slice(7) : null;
    if (!token) return c.json({ error: "missing_authorization" }, 401);

    const payload = await verifyAdminToken(token, c.env.ADMIN_JWT_SECRET);
    if (!payload) return c.json({ error: "invalid_or_expired_token" }, 401);

    c.set("admin", payload);
    await next();
  };
}
