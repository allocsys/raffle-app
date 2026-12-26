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
}

export type DrawQueueMessage =
  | { type: "execute_draw"; itemId: string }
  | { type: "poll_payment_confirmation"; topupRequestId: string }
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
  };
}
