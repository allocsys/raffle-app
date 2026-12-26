import { Hono } from "hono";
import type { Env } from "@/lib/env";
import { createDbClient } from "@/lib/db/client";
import { validateInitData } from "@/lib/telegram/initData";
import { issueSessionToken } from "@/lib/auth/session";
import { requireAuth } from "@/api/middleware/auth";
import { upsertTelegramUser } from "@/lib/users/upsert";
import { attributeReferral } from "@/lib/users/attribution";
import { parseJsonBody } from "@/lib/http";

export const authRoute = new Hono<{ Bindings: Env }>();

const SESSION_EXCHANGE_MAX_AGE_SECONDS = 5 * 60;

/**
 * POST /api/auth/session — exchange fresh Telegram initData for a 12h session token.
 * Body: { initData: string, startParam?: string } (or Authorization: tma <initData>).
 * Also upserts the user and, if startParam carries a referral code, attributes it
 * (new users only; failure to attribute never blocks sign-in, it is reported in-band).
 */
authRoute.post("/session", async (c) => {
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

  const sql = createDbClient(c.env);
  await upsertTelegramUser(sql, result.user, { force: true });

  let referral: { attributed: boolean; reason?: string } | undefined;
  if (body?.startParam !== undefined) {
    referral = await attributeReferral(sql, result.user.id, body.startParam);
  }

  const { token, expiresAt } = await issueSessionToken(result.user, c.env.BOT_TOKEN);
  const [row] = await sql<{ kyc_status: string; referral_code: string | null }[]>`
    select kyc_status, referral_code from users where telegram_id = ${result.user.id}
    -- cache-bust: now()
  `;
  return c.json({
    token,
    tokenType: "Bearer",
    expiresAt,
    user: {
      id: result.user.id,
      username: result.user.username ?? null,
      firstName: result.user.first_name,
      kycStatus: row?.kyc_status ?? "none",
      referralCode: row?.referral_code ?? null,
    },
    referral,
  });
});

// GET /api/auth/me — current user (session token or initData).
authRoute.get("/me", requireAuth("read"), async (c) => {
  const telegramUser = c.var.telegramUser;
  const sql = createDbClient(c.env);
  const [row] = await sql<{ kyc_status: string; referral_code: string | null }[]>`
    select kyc_status, referral_code from users where telegram_id = ${telegramUser.id}
    -- cache-bust: now()
  `;
  return c.json({
    user: {
      id: telegramUser.id,
      username: telegramUser.username ?? null,
      firstName: telegramUser.first_name,
      kycStatus: row?.kyc_status ?? "none",
      referralCode: row?.referral_code ?? null,
    },
  });
});
