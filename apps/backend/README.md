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
   Optional tuning (wave-1 group C): `DB_POOL_MAX` (pool size, default 5,
   clamped 1..20), `TRUSTED_PROXY_HOPS` (trusted X-Forwarded-For hops for
   rate-limit IPs, default 1 = Render edge; 0 = direct/socket only),
   `TRUST_CLOUDFLARE_IP=1` (only if Cloudflare is really in front).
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
    (`amountToman` alias x10; both must agree). Bounds 100,000..10^12 integer rial (0012).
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
- **KYC** is optional and manual; it never blocks buying. A supplied `dateOfBirth`
  must be a real, non-future date and 18+ (exact 18th birthday passes), else
  `400 under_18` / `invalid_date_of_birth`. Submitted document data URLs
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
  (disabled/deleted admins lose access immediately). First-admin setup is
  singleton-locked; once claimed it can never run again.

## Rate limiting / caching / pool (wave-1 group C, items 6/10/11/14)

- Rate limits: persisted in Postgres (`rate_limit_hits`, hashed keys) for
  admin login (10/15min/IP), admin setup (5/hour/IP) and session exchange
  (60/5min/IP + 20/5min/user+IP) so redeploys don't reset budgets;
  in-process for wallet writes (30/min/user+IP), ticket buys
  (60/min/user+IP), `GET /api/auth/me` (120/min/user+IP), admin status
  (60/min/IP), public payment-config (120/min/IP) and `/readyz`
  (300/min/IP). Client IP = X-Forwarded-For entry vouched for by
  `TRUSTED_PROXY_HOPS` (default 1, Render edge; never the spoofable first
  entry), socket address as fallback; `cf-connecting-ip` only with
  `TRUST_CLOUDFLARE_IP=1`. Every 429 is
  `{error:"rate_limited", retryAfterSeconds, message}` + `Retry-After`
  header (broadcast keeps `broadcast_rate_limited` with the same fields).
- Caching (display only; NEVER balance/ledger, queues, watchlist,
  notifications, auth/me, draw outcome, or the rate inside money
  transactions): in-process TTL — rate 45s, payment-config 30s,
  categories/tags 45s, winners 20s (admin stats/leaderboard from group B)
  — invalidated on admin settings/payment-config/item writes and draw
  resolution. HTTP: payment-config `public, max-age=30,
  stale-while-revalidate=60` + ETag; winners/categories
  `private, max-age=15` + ETag; rate `private, max-age=15`; everything
  else `Cache-Control: no-store` by default.
- Pool: `DB_POOL_MAX` ~5, connect_timeout 10s, idle_timeout 30s,
  statement_timeout 30s (draw transaction raises its own to 120s),
  lock_timeout 5s, idle-in-transaction 30s. SIGTERM/SIGINT: stop
  accepting, drain reconciler/inline dispatch (<=20s), `sql.end` (5s).
- Indexes (migration 0015): plain `CREATE INDEX IF NOT EXISTS` because the
  migration runner wraps each file in a transaction (no CONCURRENTLY);
  pre-create concurrently by hand before applying to large tables.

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

Gap-fill (migration `0013`, additive + idempotent):

- `GET /api/wallet/notifications?limit=&cursor=` — items add `read`/`readAt`,
  response adds total `unreadCount` and `nextCursor`.
  `POST /api/wallet/notifications/:id/read` (owner-only, idempotent, first
  `read_at` kept; malformed 400, other/missing 404) and
  `POST /api/wallet/notifications/read-all` -> `{ok, markedCount, unreadCount: 0}`.
- `POST /api/wallet/topup/stars/quote {amountStars}` — quote only, creates no
  top-up row/invoice; indicative rate/USD with 5-min freshness `expiresAt`. The
  binding rate locks at confirm (`POST /api/wallet/topup {method:"stars",...}`).
- `GET /api/settings/payment-config` (public) — admin-set manual payment
  instructions per method (`bank_transfer|crypto|crypto_usdt|crypto_bnb|irr|other`,
  null until set; no demo addresses), `supportUrl`, `supportUsername`,
  `supportTelegramUrl`, `termsUrl`. Admin partial update:
  `PUT /api/admin/settings/payment-config` (audit-logged); the same fields are
  also accepted optionally in `PUT /api/admin/settings` and returned by
  `GET /api/admin/settings`.
- Watchlist alerts: the reconciler notifies watchers once per user+item+kind —
  `watchlist_ending_soon` (final hour) and `watchlist_almost_full`
  (`tickets_sold >= 90%` of `reroll_threshold`, below it) — deduped in
  `watchlist_alerts`, honouring notification preferences (`drawResults`).
- Responsible-play limits: `GET|PUT /api/me/limits`
  (`dailyDepositLimitUsd`, `dailyTicketSpendLimitUsd`; 0/null = no limit).
  UTC-day usage: deposits = pending+confirmed top-ups submitted today at
  locked/quoted USD; ticket spend = purchases net of refunds today. Enforced at
  top-up submission and ticket purchase under the user row lock with
  `403 daily_deposit_limit_exceeded` / `daily_ticket_spend_limit_exceeded`
  (`limitUsd`, `usedTodayUsd`, `remainingUsd`, `resetsAt`).
- `GET /api/wallet/topup` and `GET /api/wallet/withdrawals` accept
  `?limit=&cursor=` and return `nextCursor` (default page unchanged at 50).

Admin control (migration `0014`, additive + idempotent; all admin-auth,
mutations + exports audit-logged; same handlers at `/admin/*` and `/api/admin/*`):

- `POST /api/admin/users/:id/adjust-balance {amountUsd, reason}` with
  `Idempotency-Key` header (required) — `:id` is the Telegram ID. Signed cent
  amount (|amount| <= $100,000, reason required <=500 chars); debit never
  below zero (`400 insufficient_balance`). One `admin_adjustment` ledger row
  under the user row lock; same key+payload replays the original
  `{userId, balanceUsd, adjustmentUsd}`, same key+different payload is `409`.
  User notified (`walletActivity` preference).
- `POST /api/admin/users/:id/ban {banned, reason?}` — banned users get
  `403 account_suspended` on ticket purchase, top-up (incl. Stars quote), and
  withdrawal creation; reads keep working. Pending top-ups/withdrawals stay
  admin-actionable (never auto-cancelled). Unban clears `banned_at`/`ban_reason`.
  Admin user list/detail add `banned`, `bannedAt` (epoch ms), `banReason`.
- `POST /api/admin/items/:id/pause|resume|end` — idempotent; end claims the
  item to `drawing` and enqueues the draw via the outbox (threshold met =
  draw, else full refund; terminal items return current state). Legacy
  `PATCH /admin/items/:id/pause` toggle still works.
- `GET /api/admin/audit?limit=&cursor=` — newest first keyset pagination
  (default 50, max 200): `{entries:[{id,adminId,action,targetType,targetId,
  details,createdAt}],nextCursor}`.
- `POST /api/admin/broadcast {title,body}` — announcement to all users.
  `announcement` is marketing-category: Telegram delivery only for
  marketing-opted-in users, others get the in-app record as `skipped`.
  Returns `{recipients,totalUsers,skipped,broadcastId}`. Persisted rate
  limit: 1/5min and 6/hour, else `429 broadcast_rate_limited` +
  `retryAfterSeconds`. Title <=100, body <=2000 chars.
- `GET /api/admin/export/{users|topups|withdrawals|tickets}.csv` — CSV
  attachment, header row, RFC 4180 + formula guard, newest first, internally
  keyset-batched and capped at 10,000 rows (`X-Export-Truncated` header when
  capped). No KYC document data, password hashes, session tokens, or provider
  charge IDs; withdrawal destinations included (admin-queue parity).
