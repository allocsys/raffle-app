import { Hono } from "hono";
import type { Env } from "@/lib/env";
import { createDbClient } from "@/lib/db/client";
import { validateInitData } from "@/lib/telegram/initData";
import { issueSessionToken } from "@/lib/auth/session";
import { requireAuth } from "@/api/middleware/auth";
import { upsertTelegramUser } from "@/lib/users/upsert";
import { attributeReferral } from "@/lib/users/attribution";
import { parseJsonBody } from "@/lib/http";
import {
  SESSION_IP_LIMIT,
  authMeLimiter,
  sessionUserLimiter,
} from "@/lib/auth/rateLimit";
import { clientIp, rateLimit, rateLimitedResponse } from "@/api/middleware/rateLimit";

export const authRoute = new Hono<{ Bindings: Env }>();

const SESSION_EXCHANGE_MAX_AGE_SECONDS = 5 * 60;

/**
 * POST /api/auth/session — exchange fresh Telegram initData for a 12h session token.
 * Body: { initData: string, startParam?: string } (or Authorization: tma <initData>).
 * Also upserts the user and, if startParam carries a referral code, attributes it
 * (new users only; failure to attribute never blocks sign-in, it is reported in-band).
 * Rate-limited (item 6): persisted per trusted-proxy IP before validation
 * (60/5min, survives redeploys), then in-process per user+IP after
 * validation (20/5min). 429 {error:"rate_limited", retryAfterSeconds} +
 * Retry-After header.
 */
authRoute.post(
  "/session",
  rateLimit({ scope: "session-exchange", persisted: SESSION_IP_LIMIT, key: "ip" }),
  async (c) => {
    const body = await parseJsonBody<{ initData?: unknown; startParam?: unknown }>(c.req);
    const header = c.req.header("Authorization");
    const initData =
      typeof body?.initData === "string"
        ? body.initData
        : header?.startsWith("tma ")
          ? header.slice(4)
          : null;
    if (!initData) return c.json({ error: "missing_init_data" }, 400);

    const result = await validateInitData(initData, c.env.BOT_TOKEN, SESSION_EXCHANGE_MAX_AGE_SECONDS);
    if (!result.ok) return c.json({ error: result.reason }, 401);

    const userDecision = sessionUserLimiter.check(
      `session-exchange-user:${result.user.id}:${clientIp(c)}`,
    );
    if (!userDecision.allowed) {
      return rateLimitedResponse(c, userDecision.retryAfterSeconds);
    }

    const sql = createDbClient(c.env);
    // force upsert returns kyc_status/referral_code (item 14): no re-select.
    const upserted = await upsertTelegramUser(sql, result.user, { force: true });

    let referral: { attributed: boolean; reason?: string } | undefined;
    if (body?.startParam !== undefined) {
      referral = await attributeReferral(sql, result.user.id, body.startParam);
    }

    const { token, expiresAt } = await issueSessionToken(result.user, c.env.BOT_TOKEN);
    return c.json({
      token,
      tokenType: "Bearer",
      expiresAt,
      user: {
        id: result.user.id,
        username: result.user.username ?? null,
        firstName: result.user.first_name,
        kycStatus: upserted?.kycStatus ?? "none",
        referralCode: upserted?.referralCode ?? null,
      },
      referral,
    });
  },
);

// GET /api/auth/me — current user (session token or initData). Never cached
// (plan.md NEVER-cache list; no-store default applies), rate-limited per
// user+IP, user row via the request-context loader (item 14).
authRoute.get(
  "/me",
  requireAuth("read"),
  rateLimit({ scope: "auth-me", limiter: authMeLimiter, key: "userIp" }),
  async (c) => {
    const telegramUser = c.var.telegramUser;
    const row = await c.var.loadUserRow();
    return c.json({
      user: {
        id: telegramUser.id,
        username: telegramUser.username ?? null,
        firstName: telegramUser.first_name,
        kycStatus: row?.kyc_status ?? "none",
        referralCode: row?.referral_code ?? null,
      },
    });
  },
);
