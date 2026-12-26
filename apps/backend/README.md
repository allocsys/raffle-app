# @raffle-app/backend

Node service on Render: Telegram bot webhook + Mini App API + Admin API.
Postgres via `DATABASE_URL` (Render Postgres, see root `render.yaml`).
Draws/notifications run through the transactional outbox, executed in-process;
a 60s reconciler interval claims deadlines and retries pending outbox events
(free tier: only while the service is awake, plus once at boot).

## Setup / deploy checklist

1. `npm ci`
2. Migrations: `DATABASE_URL=<postgres-url> npm run migrate` (advisory-locked,
   checksum-guarded; on Render this runs as the pre-deploy command).
   - Before applying `0009` on a database with history, check for duplicate ledger rows
     that would violate the new exactly-once unique index:
     `select user_id, type, reference_id, count(*) from wallet_transactions
      where reference_id is not null group by 1,2,3 having count(*) > 1;`
     Resolve duplicates manually first if any exist.
3. Env vars (Render dashboard, never committed): `DATABASE_URL` (from the
   database), `BOT_TOKEN`, `ADMIN_JWT_SECRET` (long random),
   `TELEGRAM_WEBHOOK_SECRET` (long random, **required** — webhook fails
   closed without it), `MINIAPP_ORIGIN`, `ADMIN_ORIGIN`, `BOT_USERNAME`.
4. Register the webhook WITH the secret:
   `https://api.telegram.org/bot<TOKEN>/setWebhook?url=https://raffle-backend-3h3i.onrender.com/telegram/webhook&secret_token=<TELEGRAM_WEBHOOK_SECRET>`
5. Local dev: `DATABASE_URL=... BOT_TOKEN=... ADMIN_JWT_SECRET=... npm run dev`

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
- **Rial (IRR) top-ups/withdrawals** (migration `0011_rial_payments.sql`): single USD
  ledger; the admin rate `platform_settings.usd_to_toman_rate` (toman per USD,
  1 toman = 10 rial, read via `GET /api/settings/rate`) is **locked at
  submission/request** and never re-read for that request.
  - Top-up: `POST /api/wallet/topup {method:"irr", amountRial, receiptReference, note?}`
    (`amountToman` alias x10; both must agree). Bounds 10,000..10^12 integer rial.
    Quoted USD = `floor(amountRial/10/rate)` to the cent, credited exactly once on
    admin approval. Admin may correct `amountRial` on approve; USD is recalculated
    with the same locked rate. Duplicate receipt reference -> 409.
  - Withdrawal: `POST /api/wallet/withdrawals {currency:"IRR", amountRial,
    method:"irr", destination, note?, idempotencyKey?}`. USD hold =
    `ceil(amountRial/10/rate)` to the cent, debited immediately under the user row
    lock. Mark-paid pays the exact rial out-of-band; reject refunds the exact USD
    hold exactly once. Idempotency-key replay never double-holds.
  - USD flows are unchanged; `currency` defaults to `USD` when omitted (legacy
    `{method:"irr", amountUsd}` is still a USD manual flow).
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

See the backend fix/upgrades reports / contracts handed to the frontend workstream.
Admin routes are mounted at both `/admin/*` (existing) and `/api/admin/*` (same handlers).

Discovery/activity/engagement (migration `0010`, additive + idempotent):

- `GET /api/items?q=&category=&tag=&featured=true&sort=ending_soon|newest|most_popular|price_asc|price_desc&limit=&cursor=`
  — live items only (open, unpaused, started, not ended); featured/pinned first
  within every sort; `{ items, nextCursor }`. Item payloads add `category`, `tags`,
  `isFeatured`, `viewCount`, `startsAt`, `hasStarted`.
- `GET /api/items/categories` — live category/tag facets with counts.
- `POST /api/items/:id/view` — popularity, deduped one counted view/user/item/UTC day.
- `GET /api/me/tickets?state=all|active|won|lost|refunded&limit=&cursor=` — grouped by item.
- `GET /api/me/activity?type=&direction=credit|debit&from=&to=&limit=&cursor=`;
  `GET /api/wallet` accepts the same params and adds `nextCursor`.
- `GET|PUT /api/me/notification-preferences` — `{drawResults, walletActivity, marketing}`;
  honoured by the Telegram notifier (muted = in-app record `skipped`, no Telegram send).
- `GET /api/referral/leaderboard?limit=&cursor=` — display names only, no Telegram
  IDs/usernames; `GET /api/referral` adds active/bonus/conversion/rank stats.
- `GET /api/winners?limit=&cursor=` — cursor-paginated winners wall.
- Admin: item create/update accept `category`, `tags`, `isFeatured`, `startsAt`
  (scheduled start: hidden from feed and not purchasable until it passes);
  `POST /admin/items/:id/clone`, `PATCH /admin/items/:id/featured`,
  `GET /api/admin/stats/timeseries?days=1..365`,
  `GET /api/admin/users?q=&kycStatus=&limit=&cursor=`, `GET /api/admin/users/:telegramId`
  (operational fields only — no destinations/receipts/KYC document data).
- `GET /readyz` and `GET /api/health` — readiness detail (DB, pending outbox/
  notifications, latest migration, webhook-secret configured flag; no secrets/PII).
  `/healthz` stays plain `ok`. Structured JSON request logs (method/path/status/
  duration/request-id, no query/headers/body) unless `LOG_REQUESTS=0`.

## Tests

`npm run typecheck && npm test` — unit tests for economics/draw fairness/initData/
sessions/rate limiting/payment validation/referral rules/discovery/pagination/
notification preferences/activity filters. Postgres integration tests for the
money-path invariants live in `src/lib/money-paths.integration.test.ts` and are
skipped unless `TEST_DATABASE_URL` points at a disposable migrated test database
(never production): `DATABASE_URL=<test-db> npm run migrate` then
`TEST_DATABASE_URL=<test-db> npm test`. Route-level concurrency against a live DB
still needs staging verification before real-money launch.
