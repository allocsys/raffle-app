# @raffle-app/bot-api

Backend Worker: Telegram bot webhook + Mini App API. See `plan.md` (repo root) — Tech Stack
section — for the full architecture rationale.

## Setup

1. `npm install`
2. Create the Postgres database (Neon/RDS) and run `migrations/0001_init.sql` against it.
3. `wrangler hyperdrive create raffle-app-db --connection-string="postgres://..."`, then put the
   returned id into `wrangler.toml`'s `[[hyperdrive]]` block.
4. `wrangler queues create raffle-app-draw-queue`.
5. `wrangler secret put BOT_TOKEN`.
6. Set `MINIAPP_ORIGIN` in `wrangler.toml` to the deployed `apps/miniapp` URL.
7. After deploying, register the webhook: `https://api.telegram.org/bot<TOKEN>/setWebhook?url=<this worker's URL>/telegram/webhook`.

## What's real vs. stubbed in this scaffold

Real: `initData` validation (`src/lib/telegram/initData.ts`), the ticket-purchase transaction
(`src/api/routes/tickets.ts` — row-locked, wallet-checked, enqueues the draw on sell-out), the
`/start` handler including referral attribution (`src/bot/bot.ts`), and the DB schema
(`migrations/0001_init.sql`).

Stubbed / placeholder, called out inline where they occur — do not treat as launch-ready:
- `executeDraw`'s random ticket selection (`src/queues/consumer.ts`) — needs the actual
  verifiable-randomness mechanism (commit-reveal / VRF / trusted RNG), still an open question in
  `plan.md`.
- `poll_payment_confirmation` queue message — on-chain confirmation polling for crypto top-ups,
  not implemented.
- Wallet top-up endpoints (crypto, Telegram Stars, IRR gateway) — no routes yet; only the debit
  side (ticket purchase) and payout side (draw payout) exist so far.
- Admin-facing endpoints (listing CRUD, platform settings) — `apps/admin` currently runs on mock
  data; no backend routes for it yet.
- Referral link format uses the raw Telegram user ID — `plan.md` still lists the actual code
  format (raw vs. short encoded) as an open question.

## Not set up yet

No migration runner (raw `.sql` files applied by hand), no CI, no local Postgres in this
sandbox to test transactions against.
