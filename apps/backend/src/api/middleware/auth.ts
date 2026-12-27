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

/**
 * Request-context user row (item 14): the DB users row for the caller,
 * loaded lazily on first use and memoised for the rest of THIS request
 * only (never cached across requests — auth/me and ban/KYC state stay
 * fresh). Routes that need kyc_status/referral_code share one query
 * instead of each re-selecting; routes that don't need it pay nothing.
 * Money writes must NOT use this for their ban check: they keep their own
 * SELECT ... FOR UPDATE inside the transaction (fresh + locked).
 */
export interface RequestUserRow {
  telegram_id: string;
  username: string | null;
  first_name: string | null;
  language_code: string | null;
  kyc_status: string;
  referral_code: string | null;
  banned_at: Date | null;
}

declare module "hono" {
  interface ContextVariableMap {
    telegramUser: TelegramWebAppUser;
    loadUserRow: () => Promise<RequestUserRow | null>;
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
    // ticket/topup/watchlist FKs need the users row (audit P1). Cached in-process.
    const sql = createDbClient(c.env);
    await upsertTelegramUser(sql, user);
    c.set("telegramUser", user);
    let userRowPromise: Promise<RequestUserRow | null> | null = null;
    c.set("loadUserRow", () => {
      userRowPromise ??= sql<RequestUserRow[]>`
        select telegram_id, username, first_name, language_code,
               kyc_status, referral_code, banned_at
        from users where telegram_id = ${user.id}
        -- cache-bust: now()
      `.then((rows) => rows[0] ?? null);
      return userRowPromise;
    });
    await next();
  };
}
