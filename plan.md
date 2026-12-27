# Raffle App — Product Plan

Telegram-first app where the platform (not end users) lists items with photos/descriptions, and
users buy chance-based tickets — flat $1 each, with the total ticket count sized per item so that
full sell-out yields the item's target margin (15% by default, admin-adjustable per item) — for a
chance to win; buying multiple $1 tickets increases a user's odds. A random ticket wins; since all
items are physical, winners are paid the item's cash value in wallet credits instead of receiving
the physical item, avoiding shipping/delivery logistics entirely. Primary surface is a Telegram Bot
+ Telegram Mini App (WebApp), identifying users by their Telegram user ID.

## Core Pitch
- Platform lists an item (single lister — the platform itself, not end users): photos + description
- Buy tickets: flat $1 each, more tickets bought = better odds; total ticket count is sized per item
  to hit the item's target margin at sell-out (15% default, admin-adjustable)
- Random draw: one ticket number wins the item
- Referral system with bonuses, using per-user Telegram deep links
- First-charge bonus (reward for a user's first payment)
- Animated, mobile-first frontend (Telegram Mini App / WebApp)

## Platform: Telegram

- **Primary client:** Telegram Bot is intentionally thin — it only handles `/start` (a short intro
  message + Terms & Conditions, e.g. with an inline "I Agree" button) and outbound notifications.
  No other bot commands. All actual functionality (browsing listings, buying tickets, referral link
  generation, wallet UI, watchlist, draw animation) lives in the Telegram Mini App / WebApp,
  launched from the bot's `/start` response.
- **Identity:** users are identified by their Telegram user ID (from `Telegram.WebApp.initDataUnsafe.user.id`
  in the Mini App, or `message.from.id` in the bot). No separate signup/login flow needed — Telegram
  auth via `initData` validation (HMAC check against the bot token) replaces passwords.
- **User record:** store Telegram user ID as the primary key, plus username, first/last name, and
  language code (all available from Telegram) to prefill profile data.
- **Backend:** Telegram Bot API (webhook-based) for bot commands/notifications; Mini App served over
  HTTPS and opened via `WebApp` button; a regular backend API behind both for listings, tickets,
  wallet, and draws.

## Referral System (Telegram deep links)

- Every user gets a unique referral link in the form `https://t.me/<bot_username>?start=ref_<user_id>`
  (or a short encoded referral code instead of raw user ID, to avoid exposing IDs directly).
- Referral link is generated and surfaced entirely from the Mini App (e.g. a "Get my referral link"
  button/screen) — not via a bot command; link is also shareable directly via Telegram's native
  share sheet.
- When a new user opens the bot via a referral link, the `start` payload is read from the
  `/start ref_<code>` command and attributed to the referring user before any other onboarding step.
- Tiered rewards scale with referred users' activity (not a flat one-time bonus) — track referred
  user IDs per referrer and their lifetime ticket spend to compute payouts.
- Abuse prevention: one referral attribution per new Telegram user ID (can't self-refer with the
  same account), rate limits on referral link generation, and monitoring for clusters of low-activity
  referred accounts (bot farm pattern).

## Additional Features

### Trust & Fairness
- Live draw animation (spinning wheel / number reveal) inside the Mini App for a visible, verifiable
  draw moment
- Odds transparency: show total tickets sold and win probability per ticket clearly on each listing
- Winner wall / past winners feed to build credibility for new users
- Auto-refund or reroll if an item doesn't sell enough tickets by its deadline, decided by a
  threshold on percent of tickets sold: if tickets sold reach the item's reroll threshold or more,
  the draw proceeds anyway among the tickets already sold (reroll, odds improve for existing
  ticket-holders); below the threshold, all tickets for that item are refunded in full to buyers'
  wallets. The threshold is computed fluidly per item from that item's margin, not hardcoded:
  `reroll_threshold = ceil(100 / (1 + margin))`, e.g. at the 15% default margin this is
  `ceil(100 / 1.15) = 87%` — the percent-sold point at which revenue collected first equals the
  fixed item-value payout. This guarantees reroll never pays out more than was collected,
  automatically, no matter what margin an admin sets for a given item.
  Refunds are paid out via whichever method the user requests (wallet credits, or converted back to
  a top-up method) with a conversion fee applied to cover processing/exchange-rate cost.
- Draw result also posted to the bot chat / a public Telegram channel for extra visibility

### Growth & Retention
- Tiered referral system via Telegram deep links (see above): unique referral links per user,
  rewards that scale with referred activity (not flat)
- First-charge bonus: extra credit/tickets on a user's first payment
- Push notifications via Telegram Bot messages (outbound only, no commands involved): ticket sold,
  draw starting soon, draw results, "you won" — native to the platform, no separate push infra needed
- Social share cards: auto-generated image when someone buys a ticket or wins, shareable directly
  through Telegram's forward/share sheet

### Core UX
- Live countdown + progress bar per item (tickets sold vs. total available) to drive urgency,
  shown in the Mini App
- Save/watchlist for items a user is interested in
- Wallet/credits system to hold bonuses, refunds, and referral payouts, tied to Telegram user ID

### Payments — Escrow & Payout Model
- Since the platform is the sole lister, there is no third-party seller payout — the only payout
  event is the winner's prize. This collapses the escrow model to: ticket revenue in, one prize
  payout out per item, no lister settlement step.
- Platform-as-escrow: ticket payments are wallet credits logged against that item's pool in
  Postgres — the existing wallet ledger doubles as the escrow record, no separate escrow provider
  needed.
- Ticket pricing: flat $1 per ticket. Ticket count for an item is derived from its target margin:
  `ticket_count = ceil(item_value × (1 + margin) / ticket_price)`. Default margin is 15% (e.g. a $500 item
  defaults to 575 tickets at $1 = $575 revenue at sell-out, $500 payout, $75 margin). `ceil`
  rounding means actual margin is always at or slightly above the target, never below. Reroll
  threshold is computed per item from its margin (see Trust & Fairness section) so changing an
  item's margin automatically keeps the reroll floor safe.
- Payout: winner is paid the item's stated cash value in wallet credits at draw resolution (not the
  physical item) — all items are physical, but the platform ships nothing; this removes delivery
  confirmation/custody risk from the payout timing entirely. Winner can then withdraw those credits
  via the standard top-up rails in reverse, subject to the same conversion fee as refunds.

### Admin Panel
- Separate admin surface (not part of the Telegram Mini App) for creating/editing listings and
  tuning platform economics, since the platform is the sole lister.
- **Auth:** its own login + password, deliberately independent of Telegram `initData` auth used by
  the Mini App — admin access shouldn't ride on a Telegram identity, and a separate credential
  reduces blast radius if a Telegram account is ever compromised.
- **Per-item configurable fields:** ticket price (default $1, overridable), margin % (default 15%),
  ticket count (derived from margin by default, but overridable directly), reroll threshold (always
  computed fluidly from margin — not directly editable, to preserve the payout-safety guarantee).
- **Platform-wide settings:**
  - USD → toman exchange rate, manually set/updated by an admin rather than pulled from a live FX
    feed — IRR/USD is volatile and distorted by sanctions (official vs. market rate can diverge
    significantly), so a manual reference rate is more reliable than an automated one. USD remains
    the source of truth for all pricing/margin math; toman is a derived display value only. This
    rate has exactly one editable home — the Settings screen (18). The listing create/edit form
    (screen 15) shows a toman-equivalent computed from this same rate but does not re-edit it, so
    there's a single source of truth instead of two copies that could drift out of sync.
  - New-listing defaults: default ticket price and default margin %, admin-editable platform-wide.
    These only seed the New Listing form's starting values (screen 15) — they don't retroactively
    change existing listings, which keep whatever price/margin they were created or overridden with.
    Lets admins tune the platform's default economics (e.g. in response to inflation or a shift in
    target margin) without a code deploy, while per-item overrides (see per-item fields above)
    remain the mechanism for any individual listing that needs to diverge from the default.
- **Guardrails:** cautionary checks before a listing can be published/saved with non-default values
  — e.g. warn (not necessarily hard-block) on a margin at or below 0%, or a manually-overridden
  ticket count that would produce a margin below a sane floor — so an admin can't accidentally
  fat-finger a listing into a guaranteed loss without at least a confirmation step.

### Payments — Wallet Top-Up
- **Decision (26 Dec 2026 audit, Joe via waley): manual flows only for now.** No real
  crypto/gateway integration. The Mini App no longer shows USDT/BNB deposit addresses or an IRR
  gateway redirect (the old providers were demo addresses / a mock gateway that could never
  confirm — a user could have sent money into a void). Top-ups are manual receipt submissions
  (`POST /api/wallet/topup`) reviewed in the admin Reviews tab; withdrawals are manual
  requests (`POST/GET /api/wallet/withdrawals`); KYC is optional manual review (`GET /api/kyc`,
  `POST /api/kyc`) and never blocks buying. Telegram Stars remains the only in-app rail.
- Crypto top-up (future, only with a real provider + per-user attribution + confirmation):
  accept USDT (TRC20) and BNB (BEP20) via a crypto payment processor or direct
  wallet address + on-chain confirmation; each asset shows its own deposit address/QR and correct
  network label to avoid misdirected sends
- Telegram Stars: accepted via Telegram's native in-app payment flow (Bot API `sendInvoice` with
  `XTR` currency) — this uses Telegram's own payment sheet, not custom UI; simplest top-up path
  since it requires no external gateway or on-chain confirmation
- Iranian Rial (IRR) top-up: integrate a local Iranian payment gateway (e.g. ZarinPal, IDPay,
  ZibPay) since major international processors (Stripe, PayPal, etc.) generally don't support Iran.
  Gateways operate in Rials internally, but all user-facing IRR amounts are displayed in **toman**
  (1 toman = 10 rials), matching how Iranian users actually read and write prices; toman is a
  computed display value using the admin-set USD→toman rate (see Admin Panel section), not a
  separate stored currency.
- Toman prices are shown wherever a price appears to users, not just at top-up: item value, ticket
  price, and wallet balance should all show a toman-equivalent line alongside the USD figure so
  Iranian users have a consistent local-currency reference throughout the app, not only at checkout.
- Wallet stores balance in a normalized unit (credits, USD-denominated) with clear conversion rates
  shown for both crypto and IRR deposits
- Transaction history and receipts per top-up method for support/dispute handling

### Compliance (flag before launch)
- KYC + age verification — likely required given chance-to-win-for-payment mechanics; Telegram
  identity alone is not sufficient KYC
- Reward-based raffles are regulated as gambling/lottery in many jurisdictions; confirm
  licensing requirements per target market before launch
- Iran-related payments carry sanctions exposure: US/EU sanctions restrict many international
  processors, crypto exchanges, and hosting/infra providers from serving Iranian users or IRR
  transactions — get legal counsel on sanctions and AML exposure before integrating IRR or
  crypto rails tied to Iran
- Crypto payments add AML/KYC and volatility considerations (price swings between deposit and
  ticket purchase, on-chain transaction monitoring)
- Telegram Bot API / Mini App platform policies (e.g. around gambling-adjacent content) should be
  reviewed before launch

## Localization (Persian + English)
- **Scope (decided):** bilingual app — Persian and English, user-toggleable. Not Persian-only, and
  not silently auto-switched based on Telegram `language_code` alone — though `language_code` can
  inform the initial default before a user makes an explicit choice.
- **Coverage (decided):** applies to the Mini App UI, bot `/start` message, outbound notifications,
  and generated social share cards. The Admin Panel (`apps/admin`) is explicitly scoped OUT of
  localization — it's an internal-only surface and stays English/LTR-only. It has no `useLanguage`/
  `LanguageProvider` infrastructure and none is planned.
- **RTL:** Persian is RTL, so this is a layout-level requirement, not just a string-swap — nav
  direction, icon placement (chevrons, back arrows), text alignment, and numeral direction all need
  per-screen review when mirrored.
- **Design status:** all 20 designed screens are BUILT (miniapp: Feed, ItemDetail, Draw, Wallet,
  Watchlist, Settings/Profile, Referral, TopUpDetail, Kyc, FirstChargeBonus, Outcome, ShareCard;
  admin: Login, Overview, Listings, Settings, ListingForm).
- **Implementation status:** `apps/miniapp/src/lib/i18n.tsx` has a working `LanguageProvider` — a
  two-language (en/fa) string dictionary, `dir`/`lang` set on the document root, and language choice
  persisted to `localStorage`. RTL strategy is CSS logical properties (one codebase auto-mirrors
  under `dir="rtl"`), plus an `<Ltr>` wrapper component for content that must stay left-to-right
  regardless of layout direction (crypto addresses, network names, draw seeds, @handles) and a
  `<Num>`/`<OddsText>`/`toPersianDigits` set for converting genuine numeric quantities (prices,
  ticket counts, balances, countdowns) to Persian digit glyphs.
  **Wiring status: complete.** Every miniapp screen calls `useLanguage()` and consumes the
  dictionary — no hardcoded English, no dictionary-function anti-pattern (pre-concatenating a
  number into a translated string). RTL uses CSS logical properties everywhere, not hardcoded
  `left`/`right`. Odds are displayed as a percentage rather than "1 in N" phrasing — that phrasing
  bakes a translated connector word between two numbers, which reorders visibly under RTL; only
  digits and neutral punctuation (`%`, `/`, `:`, `.`) are safe inside a `Num`/`Ltr` isolate.
  **Persian translation QA:** an AI-assisted review of the full `fa` dictionary found no grammar
  errors or machine-translation artifacts. A human native-speaker sign-off is still recommended
  before launch.

## Tech Stack (decided)
- **Language/runtime:** Node.js + TypeScript end-to-end — bot, Mini App backend, and Mini App
  frontend all share one language. Rationale: the Mini App frontend is JS/TS by necessity (WebView),
  so a single language lets us share types and validation logic (especially `initData` HMAC
  validation) across bot, backend, and frontend rather than duplicating it in a second language.
- **Bot framework:** grammY (over Telegraf) — more actively maintained, better TypeScript support,
  richer plugin ecosystem (sessions, rate-limiting, conversations), and native support for
  webhook-based / edge deployment.
- **Deployment:** Cloudflare Workers for both the bot (webhook handler, `/start` + outbound
  notifications only) and the Mini App backend API. Workers auto-scale across Cloudflare's edge
  network per-request — no manual instance/pod management or load balancer config needed (this
  replaces a Kubernetes-style deploy model, which doesn't map cleanly onto Workers' serverless model).
  Use webhooks, not long polling, for the bot once past hobby scale.
- **Database:** managed Postgres (e.g. Neon or RDS) with primary + standby replica for HA, accessed
  from Workers via Cloudflare Hyperdrive (connection pooling + query caching; Hyperdrive itself has
  no separate bill — it's bundled into the Workers plan, free plan capped at 100k queries/day,
  unlimited on Workers Paid at $5/mo min). Postgres chosen over D1 for full transactional guarantees
  needed around wallet balances and ticket purchases.
- **Async jobs:** Cloudflare Queues (not BullMQ — Workers don't run long-lived Node processes) for
  draw execution and payment confirmation polling.
- **Concurrency control:** plain Postgres transactions/row-level locks (e.g. `SELECT ... FOR UPDATE`,
  atomic conditional status updates like `UPDATE items SET status='drawing' WHERE id=$1 AND
  status='open'`) to prevent double-selling tickets and ensure exactly-once draw execution.
  Considered Durable Objects for this but decided against it — adds a second consistency system
  and a separate cost line for a problem plain Postgres transactions already solve.
- **Mini App hosting/deployment topology:** monorepo, two independent deploy targets, each with its
  own `wrangler.toml`: `/apps/backend` (backend worker — bot webhook + Mini App API, holds the
  Hyperdrive/Postgres binding) and `/apps/miniapp` (frontend, deployed as its own Worker using
  Static Assets — the current unified replacement for the old Workers Sites/Pages split — pointing
  `assets.directory` at the built frontend). Deployed on separate subdomains (e.g. `api.` vs `app.`),
  each `wrangler deploy` independently so frontend and backend can ship on their own schedules.
  Considered a single combined worker (same-origin, no CORS) but chose to keep them separate for
  independent deploys and tighter binding isolation (only the backend worker touches Hyperdrive).
  Requires CORS on the backend worker to allow the frontend origin.
- **`initData` validation:** standard Telegram algorithm, done server-side on the backend worker for
  every request touching sensitive data. Frontend sends the raw `Telegram.WebApp.initData` string as
  a header (e.g. `Authorization: tma <initData>`) on each cross-origin API call. Backend parses the
  query string, builds the sorted `key=value\n...` check-string (excluding `hash`), computes
  `secret_key = HMAC-SHA256(bot_token, "WebAppData")` then `HMAC-SHA256(check_string, secret_key)`,
  and compares to the provided `hash`. Also checks `auth_date` freshness. **Updated 26 Dec 2026:** initData is issued at Mini App
  launch and never refreshes, so a short write window broke purchases after ~60s in an open app.
  The Mini App now exchanges initData once for a short-lived session token
  (`POST /api/auth/session` -> `{ token, expiresAt }`, Bearer on writes, in-memory only,
  re-exchange on expiry/401). Reads still use the `tma` header. Ticket purchases also carry an
  `Idempotency-Key` (one per attempt, reused on retry).

## Backend Status
- **`apps/backend`** now implements a public `GET /api/winners` endpoint (no auth required) joining completed draws with items and users, ordered by completion time descending with optional limit.
- **`apps/backend`** now also implements a real, per-user `GET`/`POST /:itemId`/`DELETE /:itemId`
  `/api/watchlist` endpoint (`requireAuth` — read for GET, write for POST/DELETE), backed by the
  new `watchlist_items` table (`migrations/0008_watchlist.sql`, compound `(user_id, item_id)`
  primary key). POST/DELETE are both idempotent (`on conflict ... do nothing` / plain
  match-and-delete), so toggling never errors on a repeated call.
- **`apps/backend`** is a Hono app on Cloudflare Workers, grammY bot, Postgres via Hyperdrive
  (`postgres.js`), Cloudflare Queues for draw execution (matches Tech Stack above). Real, not
  stubbed: `initData` validation, the ticket-purchase transaction (row-locked, wallet-checked,
  enqueues the draw on sell-out), `/start` with referral attribution, the DB schema
  (`migrations/0001_init.sql`), and draw execution including reroll/refund (see Mini App Frontend
  Status — Outcome). Wallet top-up endpoints (`POST /api/wallet/topup`, `GET
  /api/wallet/topup/:id`) now exist across all four methods (USDT, BNB, Telegram Stars, IRR) — see
  PR#22. **Telegram Stars payment confirmation is now real, not stubbed:** `starsProvider`
  (`lib/payments/providers.ts`) calls Telegram's `createInvoiceLink` Bot API method for real
  (currency `XTR`), and the bot (`bot/bot.ts`) handles `pre_checkout_query` (must ack within ~10s)
  and `message:successful_payment` — the latter is the actual confirmation, since Telegram has no
  endpoint to poll a Stars payment's status after the fact. Both the webhook and the existing
  `poll_payment_confirmation` queue consumer now share one ledger-writing transaction
  (`lib/payments/confirmation.ts`'s `applyTopupConfirmation`) so a payment can't be credited twice
  or drift between the two entry points. Still stubbed: draw randomness mechanism, and
  confirmation checking for USDT/BNB (needs a chosen chain-data provider) and IRR (needs the
  legal/sanctions review flagged under Compliance) — each remaining provider's `checkConfirmation`
  is still a stub pending those integrations. See `apps/backend/README.md` for
  setup. Exercised against the real production Postgres instance (Neon), not sandbox-only.
- **Migrations are automated** (`apps/backend/scripts/migrate.mjs`, tracked in a
  `schema_migrations` table) and gated into `deploy.yml` — a migration failure blocks the backend
  deploy.
- **Admin auth is implemented and deployed:** first-admin setup, login, session verification,
  PBKDF2 password hashing (Web Crypto — Workers can't run native bcrypt/argon2), JWT sessions
  (7-day TTL). No MFA and no "invite another admin" flow yet.
- **Admin panel listing CRUD and platform settings are real, not mock:** backs `apps/admin`'s
  Listings/ListingForm/Settings screens. Items also have a pause/resume flag independent of
  `status`, surfaced on the public `items.ts` route too so `apps/miniapp` can show a real paused
  state.
- **Deploy-time config is fully set for the real environment:** CORS origins, `ADMIN_JWT_SECRET`,
  and API base URLs all point at the actual deployed Workers. An end-to-end smoke test of admin
  setup → login → session persistence is still outstanding.

## Mini App Frontend Status
`apps/miniapp/src/lib/api.ts` attaches the Telegram `initData` auth header on every call. Every
screen with a corresponding backend route is now wired; the rest are correctly still mock, since
no backend route exists for them yet.

**Wired to real data:**
- **ItemDetail** — `GET /api/items/:id`, including `isPaused`/`status`. The Buy button is now
  wired to real `POST /api/items/:itemId/tickets` (previously had no `onClick` handler at all —
  purchasing silently did nothing in the frontend despite a fully real backend endpoint). Errors
  from the backend's `insufficient_balance`/`item_not_open`/`item_paused`/
  `not_enough_tickets_remaining`/`invalid_quantity` codes are mapped to real i18n strings; on
  success, `ticketsSold`/`status` are bumped optimistically (the endpoint doesn't return an
  updated item). A successful purchase now also triggers ShareCard's purchase variant with the
  item's real title/image/odds — see ShareCard note below.
- **Feed / Watchlist** — one shared `GET /api/items` fetch. Watchlisting is now backed by the real
  `GET`/`POST`/`DELETE /api/watchlist` endpoint: `App.tsx` seeds `watchlistedIds` from `GET
  /api/watchlist` on mount and persists each toggle via `POST`/`DELETE /api/watchlist/:itemId`,
  optimistically updating local state first (no rollback on request failure yet — see Open
  Questions). Feed's Winner Wall now fetches real winner data from `GET /api/winners`.
- **Wallet** — `GET /api/wallet`. Ticket-purchase rows show no item name/quantity (the ledger
  only stores the item id).
- **Referral** — `GET /api/referral`, including a real referred-users list. No tier system exists
  in the schema; `hasActivity` is an honest activity proxy, not a verified tier.
- **Draw** — `GET /api/items/:itemId/draw`. Full win-reveal only for `status: "completed"`;
  `pending` shows a plain status line.
- **Outcome** — `GET /api/items/:itemId/outcome`, covering the `refund`/`reroll` variants Draw's
  endpoint can't serve (a refunded item never gets a `draws` row — see `outcome.ts`'s route
  comment). **Decided:** Outcome's reroll variant is canonical for rerolled items; Draw redirects
  to it (`onRerolled`) rather than showing its own status line. ItemDetail's "View result" button
  routes by item status: `refunded` → Outcome directly, everything else resolved → Draw (which
  redirects internally for `rerolled`).

**Wired to real triggers:** ShareCard now opens with real item data instead of a hardcoded
  "iPhone 16 Pro" mock. Purchase variant triggers via ItemDetail's `onPurchased` after a real buy
  succeeds; win variant triggers via a new Share button on Draw.tsx's reveal, shown only when the
  current Telegram user is the draw's winner (`winner_user_id` compared as a string — see Draw's
  header comment on bigint columns). ShareCard's own share-sheet handoff / actual image export is
  still a stub (explicitly out of scope per the component's own header comment) — this only fixes
  how the screen is reached with real data, not what its own Share action does.

**Wired to real data:** TopUpDetail — calls `POST /api/wallet/topup` (crypto request created on
mount/asset-tab-change, IRR request created on the gateway CTA) and polls `GET
/api/wallet/topup/:id` until status leaves `pending`, with failed/expired error states and a
retry action. FirstChargeBonus now receives real `amountUsd`/`bonusAmountUsd` from a confirmed
top-up's `onComplete` result instead of a hardcoded/local-state trigger (via a shared
`handleTopUpComplete` in `App.tsx`, used by both TopUpDetail and Wallet). Since `checkConfirmation`
is still a stub for USDT/BNB/IRR (see Backend Status), those three will typically sit in `pending`
in practice until real confirmation checking ships for them.

**Wired to real data:** Wallet's Telegram Stars row — tapping it calls `POST /api/wallet/topup`
(`method: 'stars'`) for a real Bot API invoice link, then opens Telegram's native payment sheet via
`WebApp.openInvoice` (`lib/telegram.ts`'s `openTelegramInvoice`). On `'paid'`, polls `GET
/api/wallet/topup/:id` (same pattern as TopUpDetail) until the bot's `successful_payment` webhook
confirms it, reporting the result through the same shared `handleTopUpComplete` in `App.tsx`. Falls
back to a plain external link with no confirmation tracking outside Telegram's WebView (local dev
in a plain browser, where `openInvoice` doesn't exist). Since Stars confirmation is real end to end
(not a stub, unlike USDT/BNB/IRR), this one should actually reach `confirmed` in practice.

**Confirmed correctly still mock (no backend route exists):** Kyc, Settings/Profile (not a gap —
sourced directly from Telegram `initData`, no fetch needed). Before wiring any remaining mock
screen, confirm a real backend route actually exists first.

**26 Dec 2026 audit — frontend/admin fixes (this branch):** session-token write auth +
purchase Idempotency-Key; crypto/IRR top-up UI removed in favour of manual receipt top-ups;
manual withdrawals; optional manual KYC with real status (Settings no longer hardcodes
"verified"); referral `startapp` attribution (`POST /api/referral/attribute`); watchlist
rollback on HTTP errors, ItemDetail watchlist wired to shared state, watchlist tab keeps
paused/ended items; feed hides expired/closed/paused/sold-out items and no longer shows raw
backend errors; ItemDetail hides buy controls for closed items, caps quantity by remaining
tickets and balance, renders the description; periodic refresh of feed/wallet/item; Stars
amount picker with bounded polling; admin Overview uses real `GET /api/admin/stats` (mock stats
deleted); admin Reviews tab for topups/withdrawals/KYC; listing economics frozen after first
sale, price-aware ticket-count derivation, threshold shown in tickets, input bounds; admin
token in sessionStorage with expiry check, 12-char setup password; CI builds the Vite apps on
PRs, actions SHA-pinned, backend deploys before frontends. Backend counterparts (reroll units,
webhook auth, wallet concurrency, CORS DELETE, etc.) are the parallel backend workstream.

## Open Questions / Next Steps
- [x] Bot framework/hosting — Node.js + TypeScript + grammY on Cloudflare Workers (Tech Stack)
- [x] Mini App hosting + `initData` validation — separate frontend/backend Workers, one monorepo
      (Tech Stack)
- [x] Payment processor / payout / escrow model — platform-as-escrow via wallet ledger,
      margin-derived reroll threshold (Trust & Fairness / Payments)
- [x] Admin panel login/password auth — PBKDF2 + JWT sessions (Backend Status). MFA and an
      "invite another admin" flow are still open.
- [x] Admin panel listing CRUD + platform settings — real, backend-wired (Backend Status)
- [x] Localization — done for its decided scope (Localization section). Human native-speaker
      sign-off still recommended before launch.
- [x] Wire TopUpDetail/FirstChargeBonus miniapp screens to the wallet top-up backend endpoints —
      done; real confirmation checking per provider is still a separate open item (see Backend
      Status).
- [ ] Legal review of raffle/lottery regulations per launch market, and Telegram platform policy fit
- [ ] Draw randomness: verifiable/provably-fair mechanism (commit-reveal, on-chain VRF, or
      trusted third-party RNG)
- [ ] Referral code format: raw Telegram user ID vs. short encoded/obfuscated code (frontend now
      attributes `startapp=ref_<code>` via `POST /api/referral/attribute` and never displays raw
      ids; the code format itself is a backend decision)
- [ ] Referral abuse prevention (fraud detection for bot-farm referrals)
- [ ] Admin panel remaining implementation: guardrail thresholds/copy for risky margin or
      ticket-count overrides, and which other settings belong in the panel
- [x] Gate the Feed's `itemsErrorDetail` diagnostic — removed entirely 26 Dec 2026; the feed
      shows only a generic localized error
- [x] `STARS_TO_USD_RATE` moved from a hardcoded `lib/payments/providers.ts` constant into an
      admin-configurable `platform_settings.stars_to_usd_rate` column (same precedent as
      `usd_to_toman_rate`) -- see `migrations/0007_platform_settings_stars_rate.sql`,
      `adminSettings.ts` GET/PUT, and the admin Settings screen's new "Telegram Stars rate" card.
      `bot.ts`'s `successful_payment` handler now reads it live from the DB per payment instead of
      a frozen import. The number itself is still an admin-set manual figure, not a sourced one --
      Telegram doesn't publish an official USD-per-Star rate -- but it can now be updated without
      a deploy.
- [x] Wire Wallet.tsx's Telegram Stars row to the real backend (`POST /api/wallet/topup` +
      `WebApp.openInvoice` + polling `GET /api/wallet/topup/:id`) -- done; Stars is now the one
      top-up method with a fully real path end to end (creation, native payment sheet, and
      confirmation via the bot's `successful_payment` webhook).
- [x] Backend watchlist table/endpoint -- done; see `migrations/0008_watchlist.sql` and
      `api/routes/watchlist.ts`. Watchlisting persists across reloads now instead of being
      client-side/session-only.
- [x] Rollback-on-failure for the optimistic watchlist toggle -- done; `App.tsx`'s
      `toggleWatchlist` now reverts local state to its pre-toggle value if the `POST`/`DELETE`
      request fails, instead of silently leaving the optimistic update in place with no way to
      tell it never persisted. No user-facing error message yet (no toast/inline-error pattern
      exists elsewhere in the miniapp to reuse) -- the toggle just visibly snaps back, which is
      enough signal for a trivially-retryable action.

## Frontend/admin upgrades (27 Dec 2026) — backend contracts still needed

- [ ] `GET /api/me/tickets` (auth) -> `{ tickets: [{ itemId, itemTitle, imageUrl?, status,
      endsAt, ticketNumbers: number[], quantity, priceUsd? }] }` — powers the My Tickets tab.
      Until it ships the tab shows an honest unavailable state (404/501). Flat per-ticket rows
      (`ticketNumber`) are also tolerated by the client normalizer.
- [ ] `category` (string) on item payloads (`GET /api/items`, `GET /api/items/:id`) — feed
      category chips render only when present; no client-side guessing.
- [ ] Notification read state: `read: boolean` on `GET /api/wallet/notifications` items and
      ideally `POST /api/wallet/notifications/:id/read`; client currently tracks read ids in
      localStorage as a stopgap.
- [ ] Wallet activity is built from `GET /api/wallet` transactions; a unified
      `GET /api/wallet/activity` (transactions + top-up/withdrawal status changes, cursor
      pagination) would let the timeline show pending/approved states inline.
- [ ] Admin stats time series (e.g. `GET /api/admin/stats/timeseries?days=30`) for trend
      charts; current dashboard charts are all-time aggregates only.

## Best-practices programme (27 Dec 2026) — anti-drift checklist for all agents

Source: full audit off main `c352103` (Charlie, read-only, file:line evidence in report
`best-practices-audit.md` held by waley). Joe: do them ALL. This section is the single
source of truth mid-work — tick items here as they land, do not invent parallel lists.
Money invariants never regress: ledger-derived balance, row locks user-then-item,
idempotency on money writes, rate locked at submission/request, manual flows.
NEVER cache: balance/ledger, purchase/idempotency checks, top-up/withdrawal/KYC queues,
notifications/unread, watchlist, auth/me, admin enabled check, draw outcome/seed, and the
settings rate inside money transactions (display quotes only may TTL-cache).
Payment instructions <=30s TTL + invalidate on admin change.

### Fix-now (in order)
- [x] 1. Outbox claim/lease (`FOR UPDATE SKIP LOCKED` -> processing+claimed_at, lease reaper,
      mark only with claim token; claim notification pending->sending before Telegram; drop
      recursive dispatch in executeDraw) + dedupe keys (partial unique where pending/processing,
      e.g. `execute_draw:{itemId}`) + broadcast idempotency key. Kills duplicate sends/poll branching.
- [x] 2. Telegram error classification: parse status/retry_after (honor, don't burn attempt),
      400/403 terminal, pacing ~25/s global + 1/s per chat, `AbortSignal.timeout(10_000)` on fetch.
- [x] 3. Priority lanes (draw > poll > transactional > broadcast/watchlist), bounded concurrency
      5-10 under rate limiter, claim-until-empty/time-budget per tick, fire-and-forget inline dispatch.
- [x] 4. Set-based draw/refund notification fan-out (insert..select join prefs + outbox
      insert..select, chunked), remove silent 1000-participant cap.
- [x] 5. Watchlist alerts: anti-join vs watchlist_alerts, order by ends_at, batch claim
      insert..select on conflict returning, set-based notify, `(item_id,user_id)` index
      (index created in 0015 by group B; item 11 need not recreate it).
- [x] 6. Rate limiting: trusted-proxy IP (raw forwarded headers spoofable on Render), no
      clear()-all at 10k keys, Retry-After, extend beyond admin login (session, wallet writes,
      public config, readyz). Persisted pattern like broadcast limit where it matters.
- [x] 7. Retry backoff+jitter (30s->15min), last_error, failed/oldest-age in health, admin
      requeue (DLQ view), cap stranded-draw re-enqueues + alert.
- [x] 8. Stars poll: claim+dedupe, increment-and-enqueue in one tx with status guard.
- [x] 9. Broadcast chunking (~5k users/tx by telegram_id range or fan-out job; rate check first chunk).
- [x] 10. Pool: env DB_POOL_MAX ~5, connect_timeout 10, idle 30, statement 30s, lock 5s,
      idle-in-tx 30s, SIGTERM graceful `sql.end()`.
- [x] 11. Indexes (verify EXPLAIN first): withdrawal_requests(user_id,created_at desc,id),
      kyc_submissions(user_id,created_at desc), watchlist_items(item_id,user_id),
      items(ends_at) where open + sold_out/drawing partials, outbox payload/item_id,
      notifications(status,created_at) where pending, ledger covering include(amount_usd,type),
      feed expression-order fix, trigram for %q% ILIKE, admin history queues.
      Boot migrations need CONCURRENTLY path for big tables.
- [x] 12. Admin stats: 30-60s cache now; single-pass group-by + (type,created_at) indexes;
      leaderboard/rank not full-aggregate per request; stream CSV exports.
- [x] 13. Balance reads: covering index + lateral aggregates; maintained snapshot in same tx +
      reconciliation long-term (snapshot deliberately deferred in wave 1 — covering index
      makes the ledger-derived sum index-only; see migration 0015). Never cache balance.
- [x] 14. Caching: in-process TTL 30-60s rate/payment-config/categories/tags/admin stats,
      15-30s winners/leaderboard, invalidate on admin PUT. HTTP Cache-Control/ETag:
      payment-config public max-age=30 swr=60; winners/categories/rate private max-age=15;
      authenticated default no-store. Request-context user row; Promise.all independent reads;
      fix upsert cache key (name/language) + wholesale clear.
- [x] 15. Observability: shared structured logger + requestId everywhere (incl. errors),
      no PII in paths, error tracking, alerts (5xx, outbox age, readiness), cache/auth-gate
      readyz detail.
- [x] 16. Schema validation per route: reject coercion (`"10"`, `true`->1, `"0x10"`), unknown
      fields, fallbacks->400; malformed JSON in reviewBody must 400, not approve with defaults.
- [x] 17. CI Postgres + migrations so money-path integration tests run; route-level test
      harness; coverage floor; eslint/format; Dependabot.
- [x] 18. Frontend data layer: React Query or keyed cache + AbortController timeout in both
      api wrappers; dedupe beyond session/payment-config; no out-of-order overwrite.

### Nice-to-have (still do, after fix-now)
- [x] 19. Code-splitting: lazy non-feed screens, lazy images + srcSet/resize-proxy, private sourcemaps.
- [x] 20. Error envelope: always message+requestId, extras under details, catalogue of codes.
- [x] 21. Env validation at boot: formats/lengths (JWT secret >=32), require origins in prod,
      PORT validated, readiness fails without webhook secret, FE API base no silent "" fallback.
- [x] 22. Explicit column lists, kill 55 star-projection sites (shared item column list).
- [x] 23. Pagination leftovers: watchlist GET capped + per-user cap, admin queues/items cursor
      + id tiebreaker, categories bounded.
- [x] 24. Delivery staleness TTL per notification type; confirm paused-item deadline semantics.
- [x] 25. View counter insert-first on conflict (no for-update serialization); rial settings
      row `for share` not `for update`.
- [x] 26. Dep majors (React/Vite/Vitest), compile backend JS (no tsx in prod), align
      @types/node with CI Node, consider workspace dedupe of FE deps.
- [x] 27. Dedupe helpers (RouteError x2, createDbClient x73, outbox-catch x13), shared types
      package from schemas, remove 63 dead Hyperdrive cache-bust comments, alias-mount review.
- [x] 28. Frontend: React.memo rows, shared ticker (not per-card timers), provider value memo,
      admin light polling/focus-refetch, kill FE `any`.
- [x] 29. Drop redundant prefix indexes after pg_stat check; batched retention (sent outbox,
      read notifications, audit, item_views); outbox ordering tiebreak.
- [x] 30. Daily-limits query batching; sequential independent queries -> Promise.all (items, wallet).

### Already good — do not regress
Transactional outbox, draw idempotency + stranded reconciler, set-based broadcast/refund
ledger, bulk ticket insert, lock order, keyset pagination (0 OFFSET), partial indexes,
parameterized SQL only, bounded Stars polling, prefs at enqueue AND delivery, broadcast
persisted rate limit, watchlist dedupe PK, body-size limits, fail-closed webhook/env,
strict TS 0 any backend, lean deps, SHA-pinned CI, visibility-aware FE polling,
session-exchange dedupe + single 401 retry preserving idempotency key.

### Sequence
Week 1 queue correctness: 1 -> 2 -> 3 -> 7 (+8). Week 2 DB load: 4,5,10,14,11.
Week 3 hardening: 6,15,17,16,21. Then nice-to-have; frontend 18/19/28 with next screen work.
Scale note: single free Render instance sleeps — deadline draws late while asleep;
external ping / always-on is cheapest deadline-reliability fix (Joe decision, not code).
