// Bindings declared in wrangler.toml + secrets set via `wrangler secret put`. Kept as one
// shared type so every module (bot, API routes, queue consumer) agrees on what's available.
export interface Env {
  HYPERDRIVE: Hyperdrive;
  DRAW_QUEUE: Queue<DrawQueueMessage>;

  // vars (wrangler.toml [vars])
  MINIAPP_ORIGIN: string;
  ADMIN_ORIGIN: string;

  // secrets (`wrangler secret put <NAME>`, never committed)
  BOT_TOKEN: string;
  // Signs/verifies admin session JWTs (apps/backend/src/lib/auth/adminJwt.ts). Set via
  // `wrangler secret put ADMIN_JWT_SECRET` -- see apps/backend/wrangler.toml comment.
  ADMIN_JWT_SECRET: string;
}

// Messages this worker enqueues onto DRAW_QUEUE and consumes itself (plan.md Tech Stack —
// Async jobs: Cloudflare Queues, not BullMQ, since Workers don't run long-lived processes).
export type DrawQueueMessage =
  | { type: "execute_draw"; itemId: string }
  | { type: "poll_payment_confirmation"; walletTransactionId: string };
