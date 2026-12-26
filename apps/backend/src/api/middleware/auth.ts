import type { MiddlewareHandler } from "hono";
import { validateInitData, type TelegramWebAppUser } from "@/lib/telegram/initData";
import { verifySessionToken } from "@/lib/auth/session";
import { createDbClient } from "@/lib/db/client";
import { upsertTelegramUser } from "@/lib/users/upsert";
import type { Env } from "@/lib/env";

// Auth model (audit P1): initData is issued once at Mini App launch and never refreshes,
// so the old 60s write window broke purchases after a minute of browsing. Now:
//  - Preferred: POST /api/auth/session exchanges fresh initData (<=5 min) for a 12h
//    session token sent as `Authorization: Bearer <token>`.
//  - Fallback: raw `Authorization: tma <initData>` still works, read 24h / write 1h
//    (risk-based; replay within the window is possible, hence session exchange first).
const MAX_AGE_SECONDS: Record<"read" | "write", number> = {
  read: 24 * 60 * 60,
  write: 60 * 60,
};

declare module "hono" {
  interface ContextVariableMap {
    telegramUser: TelegramWebAppUser;
  }
}

export function requireAuth(mode: "read" | "write"): MiddlewareHandler<{ Bindings: Env }> {
  return async (c, next) => {
    const header = c.req.header("Authorization");
    let user: TelegramWebAppUser | null = null;

    if (header?.startsWith("Bearer ")) {
      user = await verifySessionToken(header.slice(7), c.env.BOT_TOKEN);
      if (!user) return c.json({ error: "invalid_or_expired_session" }, 401);
    } else if (header?.startsWith("tma ")) {
      const result = await validateInitData(header.slice(4), c.env.BOT_TOKEN, MAX_AGE_SECONDS[mode]);
      if (!result.ok) return c.json({ error: result.reason }, 401);
      user = result.user;
    } else {
      return c.json({ error: "missing_authorization" }, 401);
    }

    // Upsert on authenticated access: direct/startapp opens never ran bot /start, and
    // ticket/topup/watchlist FKs need the users row (audit P1). Cached in-isolate.
    await upsertTelegramUser(createDbClient(c.env), user);
    c.set("telegramUser", user);
    await next();
  };
}
