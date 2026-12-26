import type { MiddlewareHandler } from "hono";
import type { Env } from "@/lib/env";
import { verifyAdminToken, type AdminJwtPayload } from "@/lib/auth/adminJwt";
import { createDbClient } from "@/lib/db/client";

declare module "hono" {
  interface ContextVariableMap {
    admin: AdminJwtPayload;
  }
}

// Admin identity is username/email + password, separate from Telegram users.
// The JWT is short-lived (12h) AND re-checked against the DB on every request so a
// deleted/disabled admin loses access immediately, not at token expiry (audit P0-5).
export function requireAdminAuth(): MiddlewareHandler<{ Bindings: Env }> {
  return async (c, next) => {
    const header = c.req.header("Authorization");
    const token = header?.startsWith("Bearer ") ? header.slice(7) : null;
    if (!token) return c.json({ error: "missing_authorization" }, 401);

    const payload = await verifyAdminToken(token, c.env.ADMIN_JWT_SECRET);
    if (!payload) return c.json({ error: "invalid_or_expired_token" }, 401);

    const sql = createDbClient(c.env);
    const [admin] = await sql<{ id: string; username: string; email: string | null; is_enabled: boolean }[]>`
      select id, username, email, is_enabled from admins where id = ${payload.sub}
      -- cache-bust: now()
    `;
    if (!admin || !admin.is_enabled) return c.json({ error: "admin_disabled_or_deleted" }, 401);

    c.set("admin", { ...payload, username: admin.username, email: admin.email });
    await next();
  };
}
