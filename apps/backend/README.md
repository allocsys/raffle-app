# @raffle-app/backend

Backend Worker (Cloudflare): Telegram bot webhook + Mini App API + Admin API.
Postgres via Hyperdrive, Cloudflare Queues + cron for draws/notifications/reconciliation.

## Setup / deploy checklist

1. `npm ci`
2. Migrations: `DATABASE_URL=postgres://... npm run migrate` (advisory-locked, checksummed;
   never edit an applied migration — add a new numbered file).
   - Before applying `0009` on a database with history, check for duplicate ledger rows
     that would violate the new exactly-once unique index:
     `select user_id, type, reference_id, count(*) from wallet_transactions
      where reference_id is not null group by 1,2,3 having count(*) > 1;`
     Resolve duplicates manually first if any exist.
3. Secrets (`wrangler secret put <NAME>`, never in `wrangler.toml`):
   - `BOT_TOKEN`
   - `ADMIN_JWT_SECRET` (long random value)
   - `TELEGRAM_WEBHOOK_SECRET` (long random value) — **required**; the webhook fails
     closed (503) without it.
4. Vars in `wrangler.toml`: `MINIAPP_ORIGIN`, `ADMIN_ORIGIN`, `BOT_USERNAME`
   (bot username used in referral links, no `@`).
5. Register the webhook WITH the secret:
   `https://api.telegram.org/bot<TOKEN>/setWebhook?url=<worker-url>/telegram/webhook&secret_token=<TELEGRAM_WEBHOOK_SECRET>`
6. Queue `raffle-app-draw-queue` must exist; cron trigger is in `wrangler.toml`.

## Money flows (manual by design)

- **Telegram Stars** is the only automated top-up rail. Invoices are quote-locked
  (rate + USD amount snapshotted at creation, 1h expiry); `successful_payment` is bound
  to payer Telegram ID + `XTR` currency + exact Stars amount + unique charge ID.
- **Manual top-ups** (bank transfer / crypto / IRR / other): the user submits
  `{amountUsd, method, receiptReference, note?}`. The backend never returns a deposit
  address or gateway URL. An admin verifies the payment out-of-band and approves/rejects
  in the admin queue; the wallet is credited exactly once, only on approval. Duplicate
  receipt references are blocked while pending/confirmed.
  - Admin process: check the referenced payment actually arrived (bank/crypto/IRR
    records you control), confirm the amount, then approve (optionally correcting
    `amountUsd` to what arrived) or reject with a note.
- **Withdrawals**: requesting holds (debits) the amount immediately so it can't be
  spent or withdrawn twice. Admin pays out-of-band, then marks paid (finalizes; no
  further ledger movement) or rejects (hold refunded exactly once).
- **KYC** is optional and manual; it never blocks buying. Submitted document data URLs
  are hashed (SHA-256) and only metadata/reference/hash are stored — raw document bytes
  are never written to Postgres.
- **Referrals**: opaque per-user codes; bonus (`platform_settings.referral_bonus_usd`,
  default $1) is paid to the referrer on the referred user's first confirmed top-up.
- **First-charge bonus**: 10% on a user's first confirmed top-up, exactly once.

## Draw fairness (commit-reveal)

At item creation the server generates a 256-bit seed and publishes `drawSeedHash`
(SHA-256) in the item API. At draw time the seed + transcript are published for both
completed and rerolled draws (`GET /api/items/:id/draw`); anyone can verify
`sha256(seed) == drawSeedHash` and the rejection-sampling selection
(`src/lib/draw/fairness.ts`). Residual trust: the operator generates the seed, so
seed-grinding at creation is theoretically possible; the commitment prevents changing
the seed after seeing sales. Legacy items created before migration 0009 have no
commitment (`seedHash: null` in the transcript).

## Auth

- Mini App: `POST /api/auth/session {initData}` (fresh, <=5 min) -> 12h Bearer token.
  Raw `Authorization: tma <initData>` still works (read 24h / write 1h).
- Admin: username/email + password (min 12 chars), 12h JWT re-checked against the DB
  (disabled/deleted admins lose access immediately). Login/setup are rate-limited
  in-Worker (best-effort per isolate — add a WAF rate rule for production).
  First-admin setup is singleton-locked; once claimed it can never run again.

## API

See the backend fix report / contract handed to the frontend workstream. Admin routes
are mounted at both `/admin/*` (existing) and `/api/admin/*` (same handlers).

## Tests

`npm run typecheck && npm test` — unit tests for economics/draw fairness/initData/
sessions/rate limiting/payment validation/referral rules. DB-transaction paths
(concurrency, exactly-once credits) rely on row locks + unique indexes and still need
Postgres integration tests before real-money launch.
