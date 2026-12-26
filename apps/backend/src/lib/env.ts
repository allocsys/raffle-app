// Bindings declared in wrangler.toml + secrets set via `wrangler secret put`.
export interface Env {
  HYPERDRIVE: Hyperdrive;
  DRAW_QUEUE: Queue<DrawQueueMessage>;

  // vars (wrangler.toml [vars])
  MINIAPP_ORIGIN: string;
  ADMIN_ORIGIN: string;
  BOT_USERNAME?: string; // for referral links; defaults to the historical bot name

  // secrets (`wrangler secret put <NAME>`, never committed)
  BOT_TOKEN: string;
  ADMIN_JWT_SECRET: string;
  // Telegram webhook secret_token. REQUIRED: the webhook fails closed (503) without it.
  // Set the same value via setWebhook?secret_token=... (see README).
  TELEGRAM_WEBHOOK_SECRET?: string;
}

export type DrawQueueMessage =
  | { type: "execute_draw"; itemId: string }
  | { type: "poll_payment_confirmation"; topupRequestId: string }
  | { type: "send_notification"; notificationId: string };
