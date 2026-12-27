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
   `ADMIN_SETUP_SECRET` (needed to create the first admin),
   `TELEGRAM_WEBHOOK_SECRET` (long random, **required** — webhook fails
   closed without it), `MINIAPP_ORIGIN`, `ADMIN_ORIGIN`, `BOT_USERNAME`.
   Optional tuning (wave-1 group C): `DB_POOL_MAX` (pool size, default 5,
   clamped 1..20), `TRUSTED_PROXY_HOPS` (trusted X-Forwarded-For hops for
   rate-limit IPs, default 1 = Render edge; 0 = direct/socket only),
   `TRUST_CLOUDFLARE_IP=1` (only if Cloudflare is really in front).
4. Register the webhook WITH the secret AND `allowed_updates` including
   `channel_post` + `my_chat_member` (Raffle Hub sponsor verification;
   Telegram's default set excludes `channel_post`, so code-post proof
   silently never arrives without this). The backend does not call
   setWebhook at boot — run once per bot/deploy URL:
   `curl -X POST https://api.telegram.org/bot<TOKEN>/setWebhook -H 'Content-Type: application/json' -d '{"url":"https://raffle-backend-3h3i.onrender.com/telegram/webhook","secret_token":"<TELEGRAM_WEBHOOK_SECRET>","allowed_updates":["message","callback_query","pre_checkout_query","channel_post","my_chat_member"]}'`
   Never put the bot token in client code, logs, or stored avatar URLs:
   sponsor avatars are proxied token-free via
   `GET /api/sponsors/:username/avatar` (only the photo `file_id` is stored).
   Backups: in the admin panel, More, Export. To move to a new database, deploy
   against it, create a temporary admin, then use "Restore backup" on the same
   screen and sign in with your old password.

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
  With the opt-in auto mode (migration `0023`), the backend refreshes it every
  5 minutes from Wallex, falling back to Nerkhsanj (`src/lib/usdRate.ts`).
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

Scoped agent tokens (migration `0021`, additive + idempotent): a
long-lived, narrowly-scoped credential for an automated agent, presented
as `Authorization: Bearer rfa_...` (the `rfa_` prefix distinguishes it
from an admin JWT; it never satisfies admin-JWT auth elsewhere). Only the
SHA-256 hash is stored; the raw token is shown exactly once at creation.
Admin JWT only (agents get `403 agent_scope_denied` here):

- `POST /api/admin/agent-tokens {name, scopes, expiresInDays?}` ->
  `201 {id,name,scopes,expiresAt,createdAt,lastUsedAt,revokedAt,createdBy,token}`.
  Name 1-80 chars; scopes a non-empty subset of the four below;
  `expiresInDays` integer 1-365 or omitted/null for no expiry.
- `GET /api/admin/agent-tokens` -> `{tokens:[...]}` (never token/hash).
- `DELETE /api/admin/agent-tokens/:id` -> revoke, idempotent.

Scopes (explicit method+path allowlist, default deny
`403 agent_scope_denied` with `requiredScope` when the route exists for
another scope; unknown/revoked/expired token = `401
invalid_or_expired_token`; 120 req/min/token then `429 rate_limited` +
`Retry-After`):

- `items:write` — item list/detail, create, edit, pause/resume/end,
  clone, featured. (Item delete stays admin-only.)
- `settings:write` — read/write platform settings, payment-config,
  sponsor-economics.
- `reports:read` — stats, timeseries, CSV exports, audit log, outbox
  read. (Outbox requeue stays admin-only.)
- `queues:read` — read-only topups/withdrawals/KYC/sponsors/campaigns/
  users lists + details.

Never agent-reachable, whatever the scopes: topup/withdrawal/KYC
approve/reject, escrow confirm/reject/void/release-share, campaign/
sponsor approve/reject/ban/unban, adjust-balance, user ban, broadcast,
token management, admin auth. Agent actions audit-log with
`actorType:"agent"`, `actorId` = token id, `actorName` = token name
(`adminId` null); audit reads expose those fields additively.

## Observability / errors / env (wave-2 group A, items 15/20/21/27)

- **Logger** (`src/lib/logger.ts`): one structured JSON line per event
  (`{ts, level, msg, requestId, ...}`); `LOG_LEVEL` / `LOG_REQUESTS=0`
  tune it. Logged paths redact ids (`/api/items/:id/tickets`), query
  strings/headers/bodies/Telegram ids are never logged, and
  secret/PII-shaped fields are dropped by the logger itself. Every request
  gets a `requestId` (safe client `X-Request-Id` honoured, else UUID),
  echoed in the `X-Request-Id` response header and in error bodies.
- **Error tracking / alerts**: unhandled errors and every 5xx emit a
  structured `level:"error"` line (`msg:"unhandled_error"|"http_5xx"`,
  with requestId/method/redacted path/status) — alert on that in the log
  drain. Optionally set `ERROR_WEBHOOK_URL` (https; treat as a secret if
  it embeds a token) to also POST the same scrubbed payload to a collector
  (Sentry tunnel, Better Stack, Telegram-alert relay, ...); delivery is
  fire-and-forget with a 3s timeout and never blocks requests. Outbox
  age/failed and readiness alerting: poll `GET /readyz` (below).
- **Readiness**: `GET /readyz` (alias `/api/health`) is public-minimal
  (`{status, requestId}`); detail (`checks`, `outbox`
  pending/processing/failed/`oldestPendingAgeSeconds`, uptime) requires an
  enabled admin's Bearer JWT or `X-Internal-Token: $INTERNAL_HEALTH_TOKEN`
  (`?detail=1` alone does not unlock it). The DB probe is cached 5s.
  Ready (200) requires DB **and** `TELEGRAM_WEBHOOK_SECRET`; otherwise 503.
  `/healthz` remains the plain liveness probe Render health-checks.
- **Error envelope** (`src/lib/errors.ts`): every JSON error is
  `{error: <code>, message, requestId, details?, ...extras}` — `error`
  stays the machine code Beta reads, historical top-level extras
  (`retryAfterSeconds`, `limitUsd`, `status`, ...) are preserved **and**
  mirrored under `details`. `ERROR_CODES` is the catalogue; add new codes
  there first. One shared `RouteError` (was duplicated in tickets/wallet).
- **Env validation** (`src/lib/env.ts`, at boot): fails only on missing
  `DATABASE_URL`/`BOT_TOKEN`/`ADMIN_JWT_SECRET`, non-Postgres
  `DATABASE_URL`, or missing/invalid/non-https `MINIAPP_ORIGIN`/
  `ADMIN_ORIGIN` in production (render.yaml sets both). Warns (no values
  logged) on `ADMIN_JWT_SECRET` < 32 chars (rotate when convenient — not
  boot-fatal, so the live secret cannot brick deploys), missing/short
  `TELEGRAM_WEBHOOK_SECRET`, malformed bot token/username, non-integer
  pool/proxy knobs, short `INTERNAL_HEALTH_TOKEN`, invalid
  `ERROR_WEBHOOK_URL`. `PORT` must be an integer 1..65535 (default 10000).
  Frontend `VITE_API_BASE_URL` (no silent `""` fallback) is a frontend
  concern, noted only.
- **Dedupe (27)**: `db(c)` request-context helper replaces the repeated
  `createDbClient(c.env)` in routes/middleware (same shared pool;
  bot/queues keep `createDbClient(env)`); fire-and-forget outbox dispatch
  already had one helper (`dispatchOutboxSoon`, 14 call sites) and now
  reports through the error hook; 57 dead Hyperdrive cache-bust comments
  removed (direct Postgres on Render — no query cache); alias mounts
  (`/admin/*` + `/api/admin/*`) reviewed and **kept** (both are live
  client contracts, same handlers — see `src/index.ts`); shared types are
  exported from `src/lib/sharedTypes.ts` (no new package inside backend
  scope — move to a workspace package when one is approved).

## Schema validation (wave-2 group B, item 16)

- **Helper** (`src/lib/schema.ts`, no new dependency): every write route
  declares a per-route wire schema (allowlists matching the Beta contracts,
  including aliases `note`/`reason`, `idempotencyKey`,
  `receiptReference`/`reference`/`referenceNote`, `amountToman`,
  `supportTelegramUsername`, limits aliases). Unknown fields are `400`
  (`validation_failed` + `field`, or the field's historical error code).
- **No coercion**: numeric fields must be JSON numbers (`"10"`, `"0x10"`,
  `true` -> 400), booleans JSON booleans, integers JSON integers.
  Deliberate exception: `amountRial`/`amountToman` also accept
  digit/decimal strings (bigint-safe wire format) — never hex/boolean.
  Query integers (`limit`, `days`, cursors) are decimal-digits only.
- **Malformed JSON is always `400 invalid_json`** — in particular admin
  review approve/reject (`reviewBody`): empty body/`{}` still means
  approve-with-defaults, but a malformed body no longer approves.
  Optional-body action routes (pause/resume/end/clone/featured-adjacent,
  watchlist, view, notification read, outbox requeue) accept empty/`{}`
  (plus optional `note`/`reason`) and reject anything else.
- **Fallbacks removed**: Stars top-up/quote now requires
  `amountStars`/`requestedAmount` (no silent 100-star default); invalid
  admin queue `status`/`limit` and admin items `limit`/`featured` are
  400s instead of silent defaults/clamps (see pagination section).
- **Rial approve**: Beta `{amountRial, amountUsd}` is accepted;
  `amountUsd` is ignored and USD is recalculated from `amountRial` at the
  locked rate. `amountUsd` alone on a rial row is still
  `400 rial_amount_correction_required` (rate never goes fluid).
- Body `idempotencyKey` is honoured as an alias for the
  `Idempotency-Key` header on broadcast and adjust-balance.

## Explicit column lists (wave-2 group B, item 22)

- Recount at group-B start: **56** star-projection sites in `src`
  (audit said 55); after: **0** in `src` outside tests
  (`grep -rnE '\b(select|returning) ([a-z_]+\.)?\*' src`, excluding
  `*.test.ts`; the 4 remaining test-file sites are EXPLAIN probes in
  `wave1-group-c.integration.test.ts`, exempt). `count(*)` aggregates
  are not projections and remain.
- Shared lists live in `src/lib/db/columns.ts` (`itemColumns`,
  `topupColumns`, `withdrawalColumns`, `kycColumns`, `adminColumns`,
  `platformSettingsColumns`, `notificationPreferenceColumns`,
  `walletTransactionColumns`), mirroring `lib/db/types.ts`. Response
  shapes are unchanged.
- The shared item list excludes `draw_seed_secret`; only the draw
  executor selects it (`ITEM_COLUMNS_WITH_SECRET`). Public/admin item
  reads no longer fetch the commit-reveal secret at all.

## Pagination leftovers + cursor precision (wave-2 group B, item 23)

- **Watchlist**: per-user cap **200** (`MAX_WATCHLIST_PER_USER`).
  `GET /api/watchlist` defaults to a 200 page (existing one-shot client
  seeding unchanged at/under the cap), accepts `?limit=&cursor=`, and
  returns additive `nextCursor`. Adding a new item at/over the cap is
  `400 watchlist_full` (+`limit`); re-adding an existing item stays
  idempotent, and pre-cap rows are never deleted.
- **Admin queues** (topups/withdrawals/KYC): cursor pagination,
  oldest-first `(created_at, id)` keyset, default 50/max 200, additive
  `nextCursor`. Invalid `status`/`limit`/`cursor` are 400s (previously
  status silently fell back to `pending` and limit was clamped).
  Admin audit-log (`/api/admin/stats/audit-log`) likewise.
- **Admin items**: cursor pagination (featured, then newest, `id`
  tiebreaker), default 200/max 500, additive `nextCursor`; invalid
  `limit`/`featured` are 400s instead of fallback/clamp/ignore.
- **Categories** facet is bounded (`limit 100`, like tags already was).
- **Cursor microsecond fix** (wave-1 leftover): timestamptz has
  microsecond precision, JS `Date` only milliseconds — cursors minted
  from `toISOString()` skipped same-millisecond rows. Paginated queries
  now select `to_char(ts at time zone 'UTC', '...SS.US"Z"') as cursor_ts`
  and mint cursors from that exact text (`lib/pagination.ts`
  `cursorTimestamp`). Cursor shape is unchanged, so old millisecond
  cursors still validate. Bigint/numeric sort keys (view_count,
  ticket_price_usd, leaderboard counts/earnings) are carried as exact
  decimal text, never JS numbers. Same-ms no-skip/no-dupe is unit-tested
  (`pagination.test.ts`) and integration-tested against Postgres.

## Notification staleness + paused deadlines (wave-2 group B, item 24)

- **Per-type delivery TTL** (`lib/notificationStaleness.ts`, migration
  `0016_wave2_group_b.sql` adds `notifications.expires_at`, set at
  enqueue on every path: single, draw/refund/watchlist fan-out,
  broadcast): watchlist ending-soon 1h, almost-full 6h,
  announcement/marketing 24h, draw results 7d, money/account notices
  (topup/withdrawal/kyc/referral/admin-adjustment/account) 30d,
  unknown types 7d. Pending rows are backfilled by the same TTLs.
- **Delivery check**: the consumer re-checks staleness under its claim
  before any Telegram call; expired notifications are marked
  `skipped` (in-app record kept, no push). Watchlist alerts are also
  skipped when the item has ended/resolved/been paused (or, for
  almost-full, reached its threshold) even inside the TTL. The
  reconciler bulk-expires up to 1000 pending expired rows per tick.
  An explicit admin outbox requeue extends `expires_at` by the type
  TTL (admin intent overrides staleness).
- **Paused-item deadline semantics (audited, confirmed, tested)**:
  pausing halts ticket sales (`409 item_paused`), feed visibility, and
  watchlist alerts, but does **not** stop or extend the deadline.
  When `ends_at` passes, an open item is claimed for draw/refund
  whether or not it is paused — buyers are never stranded by a
  forgotten pause. Admin "end now" likewise works paused-or-not and
  clears the pause. To keep an item open longer, resume it and/or move
  `ends_at` before the deadline.

## View counter + rial rate lock (wave-2 group B, item 25)

- **View counter insert-first**: `POST /api/items/:id/view` no longer
  takes `SELECT ... FOR UPDATE` on the item row (which serialized all
  concurrent viewers). The `item_views` insert (unique per
  item+user+day, `INSERT..SELECT` so unknown items still 404) is the
  claim; only the claimer atomically increments `view_count`.
  Response `{viewCount, counted}` unchanged.
- **Rial settings row `FOR SHARE`**: rial top-up and rial withdrawal
  read `usd_to_toman_rate` with `FOR SHARE` instead of `FOR UPDATE`.
  Rate-lock semantics are preserved: a share lock conflicts with the
  admin settings UPDATE's row lock, so a submission either reads the
  old rate before the admin commits (holding the share to commit, so
  the locked rate stored on the request is the one quoted) or blocks
  until the admin commits and READ COMMITTED re-reads the new rate.
  Concurrent rial submissions now share instead of serializing against
  each other on the singleton settings row. Integration-tested:
  second share reader proceeds, admin UPDATE waits.

## TON top-ups

Set `TON_DEPOSIT_ADDRESS` (a wallet you control) to enable them; optionally
`TONCENTER_API_KEY`. `POST /api/wallet/topup {method:"ton", amountUsd}` returns
an amount, address and comment. Every 30s the server reads the address's
transactions and credits matches (`src/lib/payments/ton.ts`). The quoted rate
holds for 15 minutes; later payments use the current rate. Payments with a
missing or wrong comment, a second payment on the same comment, or ones more than
24h after the request are not credited: handle them by hand.
