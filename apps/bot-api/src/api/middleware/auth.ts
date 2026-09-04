import type { MiddlewareHandler } from "hono";
import { validateInitData, type TelegramWebAppUser } from "@/lib/telegram/initData";
import type { Env } from "@/lib/env";

// Read-only views tolerate an older initData snapshot (Mini App may have been backgrounded);
// write actions use a much shorter window since they authorize spending. Route handlers pick
// which one applies by choosing requireAuth("read") vs requireAuth("write").
const MAX_AGE_SECONDS: Record<"read" | "write", number> = {
  read: 24 * 60 * 60,
  write: 60,
};

declare module "hono" {
  interface ContextVariableMap {
    telegramUser: TelegramWebAppUser;
  }
}

/**
 * Expects `Authorization: tma <initData>` (plan.md Tech Stack — `initData` validation). On
 * success, sets `c.var.telegramUser` for downstream handlers. On failure, short-circuits with
 * 401 — this is the only place in the API that decides identity, so route handlers can trust
 * `c.var.telegramUser` without re-checking anything.
 */
export function requireAuth(mode: "read" | "write"): MiddlewareHandler<{ Bindings: Env }> {
  return async (c, next) => {
    const header = c.req.header("Authorization");
    const initData = header?.startsWith("tma ") ? header.slice(4) : null;
    if (!initData) return c.json({ error: "missing_authorization" }, 401);

    const result = await validateInitData(initData, c.env.BOT_TOKEN, MAX_AGE_SECONDS[mode]);
    if (!result.ok) return c.json({ error: result.reason }, 401);

    c.set("telegramUser", result.user);
    await next();
  };
}
