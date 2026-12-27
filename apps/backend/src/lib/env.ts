// Runtime configuration from process.env (Render dashboard / local shell).
// Secrets are set in Render, never committed.
export interface Env {
  DATABASE_URL: string;
  MINIAPP_ORIGIN: string;
  ADMIN_ORIGIN: string;
  BOT_USERNAME?: string;
  BOT_TOKEN: string;
  ADMIN_JWT_SECRET: string;
  // Telegram webhook secret_token. REQUIRED: webhook fails closed (503) without it.
  TELEGRAM_WEBHOOK_SECRET?: string;
  // Item 10: Postgres pool size (default 5, clamped 1..20; see lib/db/client.ts).
  DB_POOL_MAX?: string;
  // Item 6: trusted reverse-proxy hops in front of this process for
  // rate-limit client-IP resolution (default 1 = Render's edge; 0 = direct,
  // socket address only; see lib/auth/rateLimit.ts).
  TRUSTED_PROXY_HOPS?: string;
  // Item 6: set "1"/"true" ONLY when Cloudflare really is in front, to trust
  // cf-connecting-ip. Default off (direct Render deploy has no Cloudflare).
  TRUST_CLOUDFLARE_IP?: string;
}

export type DrawQueueMessage =
  | { type: "execute_draw"; itemId: string }
  | { type: "poll_payment_confirmation"; topupRequestId: string; pollAttempt?: number }
  | { type: "send_notification"; notificationId: string };

export function envFromProcess(): Env {
  const required = ["DATABASE_URL", "BOT_TOKEN", "ADMIN_JWT_SECRET"] as const;
  const missing = required.filter((k) => !process.env[k]);
  if (missing.length > 0) throw new Error(`Missing required env vars: ${missing.join(", ")}`);
  return {
    DATABASE_URL: process.env.DATABASE_URL!,
    MINIAPP_ORIGIN: process.env.MINIAPP_ORIGIN ?? "http://localhost:5173",
    ADMIN_ORIGIN: process.env.ADMIN_ORIGIN ?? "http://localhost:5174",
    BOT_USERNAME: process.env.BOT_USERNAME,
    BOT_TOKEN: process.env.BOT_TOKEN!,
    ADMIN_JWT_SECRET: process.env.ADMIN_JWT_SECRET!,
    TELEGRAM_WEBHOOK_SECRET: process.env.TELEGRAM_WEBHOOK_SECRET,
    DB_POOL_MAX: process.env.DB_POOL_MAX,
    TRUSTED_PROXY_HOPS: process.env.TRUSTED_PROXY_HOPS,
    TRUST_CLOUDFLARE_IP: process.env.TRUST_CLOUDFLARE_IP,
  };
}
