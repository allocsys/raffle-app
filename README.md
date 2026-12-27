# raffle-app

Telegram Mini App raffle: list items, sell chance-based tickets, random draw
wins the item. Referrals, bonuses, bilingual (English/Persian) UI.

## Layout

- `apps/miniapp` — Telegram Mini App frontend (React + Vite)
- `apps/admin` — admin panel frontend (React + Vite)
- `apps/backend` — Node API + bot on Render (see `apps/backend/README.md`, `render.yaml`)
- `plan.md` — product plan and implementation status

## Money flows (manual, as of the 26 Dec 2026 audit fixes)

There is **no live crypto deposit address and no IRR payment gateway** in the
app. Do not send crypto to any address shown by an older build.

- **Top-up:** manual receipt submission (`POST /api/wallet/topup`),
  reviewed by an admin before crediting; or Telegram Stars in-app.
- **Withdrawal:** manual request (`POST /api/wallet/withdrawals`), reviewed
  and paid out by an admin.
- **KYC:** optional manual verification (`GET /api/kyc`,
  `POST /api/kyc`). It never blocks buying tickets.
- Admins review all three queues in the admin panel's **Reviews** tab
  (`/api/admin/topups`, `/api/admin/withdrawals`, `/api/admin/kyc`) and see
  real platform stats from `GET /api/admin/stats`.

## Auth

The Mini App exchanges Telegram `initData` for a short-lived session token
(`POST /api/auth/session` `{initData,startParam?}` → `{ token, expiresAt, user }`)
and sends it as a Bearer token on writes and auth-required reads, so an open Mini App does not start failing writes when the
initData freshness window passes. Ticket purchases carry `idempotencyKey` in the body and an
`Idempotency-Key` header (one per attempt, reused on retry). Stars top-ups
use the same `POST /api/wallet/topup` with `{method:"stars",amountStars}`
and show the backend quote (`quotedRate`/`quotedAmountUsd`). ShareCard
exports a real 1080×1080 PNG (canvas, no extra dependency).

## Development

```sh
cd apps/miniapp   # or apps/admin
npm ci
npm test
npm run typecheck
npm run build
```

CI (`.github/workflows/ci.yml`) runs typecheck, tests, and the Vite build
for both frontends on pull requests, and deploys the backend before the
frontends when both change together.

No license file yet — all rights reserved by the repository owner until one
is added.

## Deploy (Render, free tier for now)

`render.yaml` is the whole topology: one Node web service (`raffle-backend`),
Render Postgres (`raffle-db`), one static site (`raffle-app`, mini app
at `/`, admin at `/admin`). No Hyperdrive/Neon/queues/wrangler. Free tier caveats:
backend spins down when idle (cold start on wake; reconciler runs while
awake + at boot) and free Postgres expires after 30 days — upgrade the
database before real money. Set `BOT_TOKEN`, `ADMIN_JWT_SECRET`,
`TELEGRAM_WEBHOOK_SECRET` when Render prompts on first Blueprint deploy,
register the Telegram webhook to
`https://raffle-backend-3h3i.onrender.com/telegram/webhook` with the matching
`secret_token`, and point BotFather's Mini App URL at
`https://raffle-miniapp.onrender.com`.
