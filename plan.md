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
  `ticket_count = ceil(item_value × (1 + margin) / $1)`. Default margin is 15% (e.g. a $500 item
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
- Crypto top-up: accept USDT (TRC20) and BNB (BEP20) via a crypto payment processor or direct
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
  dictionary; no screen has hardcoded English left in its UI strings, and no dictionary-function
  anti-pattern (pre-concatenating a number into a translated string) exists anywhere in the codebase.
  Persian numeral formatting, once listed as deferred, is now implemented across Feed, ItemDetail,
  Draw, Wallet, Referral, TopUpDetail, FirstChargeBonus, Outcome, and ShareCard.
  A recurring class of RTL layout bug — hardcoded `textAlign: "left"`/`"right"` instead of the
  logical `"start"`/`"end"` — was found and fixed across five spots (back buttons in Referral,
  ItemDetail, TopUpDetail, Kyc; the Feed hero countdown block). This bug had slipped past an earlier
  RTL fix pass because that pass focused on `<Ltr>`-wrapping and dictionary wiring, not hardcoded
  physical-direction CSS properties.
  A second, subtler bidi bug was found and fixed in `OddsText`: it composed "1 in N" odds
  (`1 ${oddsConnector} ${n}`, e.g. "1 in 850" / "۱ در ۸۵۰") by baking the translated connector
  word ("in"/"در") *inside* the same `<Num dir="ltr">` isolate as the numbers. That reads correctly
  in isolation but scrambles the visual reading order once embedded in the page's surrounding RTL
  flow — confirmed on-device (screenshot showed "در ۵۲۰ ۱ شانس" instead of "۱ در ۵۲۰ شانس").
  Root cause: a translated WORD must never sit inside a `Num`/`Ltr` isolate together with numbers —
  only digits and neutral punctuation (`%`, `/`, `:`, `.`) are safe there, same as the established
  `progressPct`/ticket-count patterns elsewhere. Fixed by replacing "1 in N" phrasing with a
  percentage (`100/n`, adaptive precision) across the whole app (both languages, not just Persian) —
  `oddsConnector` removed from the dictionary entirely as now-unused.
  **Persian translation QA:** an AI-assisted linguistic review of the full `fa` dictionary (~150
  strings) found no grammar errors, no machine-translation artifacts, and consistent terminology and
  register across all screens. One subjective/stylistic note was flagged (not fixed, since it's not
  an error): `itemDetail.itemValue` uses the loanword "آیتم" where other strings lean more native.
  (A previously-flagged note about `referral.tierHelperPrefix` no longer applies — that key and the
  fabricated tier-target UI it belonged to were removed; see Mini App Frontend Status.) A human
  native-speaker sign-off is still recommended before launch as a final check.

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
  and compares to the provided `hash`. Also checks `auth_date` freshness (short window for write
  actions like buying tickets, more lenient for read-only views). On success, trusts the embedded
  `user` object as the authenticated identity. Validation is stateless per-request (no session
  store, no JWT layer) — HMAC-SHA256 is cheap enough that a second trust mechanism isn't worth the
  added complexity unless a concrete need for it shows up later.

## Backend Status
- **`apps/backend` scaffolded.** Hono app on Cloudflare Workers, grammY bot, Postgres via
  Hyperdrive (`postgres.js`), Cloudflare Queues for draw execution — matches the Tech Stack
  section above. Real (not stubbed): `initData` validation, the ticket-purchase transaction
  (row-locked with `SELECT...FOR UPDATE`, wallet-balance-checked, enqueues the draw on sell-out),
  the `/start` handler with referral attribution, and the DB schema (`migrations/0001_init.sql`
  — users, items, tickets, an append-only `wallet_transactions` ledger, draws, referrals,
  platform_settings). See `apps/backend/README.md` for setup steps and a full list of what's
  stubbed (draw randomness mechanism, crypto payment confirmation polling, wallet top-up
  endpoints — admin-facing CRUD routes beyond auth, `apps/admin` still runs on mock data there).
  Exercised against the real production Postgres instance (Neon) via the migration runner below —
  no longer sandbox-only.
- **Migrations are now automated.** `apps/backend/scripts/migrate.mjs` connects directly via
  `DATABASE_URL` (not the Hyperdrive binding, which is only reachable from inside a deployed
  Worker), tracks applied files in a `schema_migrations` table, and applies any
  `migrations/*.sql` file not yet recorded. Wired into `deploy.yml` as a path-filtered CI job
  (triggers only when `apps/backend/migrations/**` changes) that gates the backend deploy job on
  migration success. Raw `.sql` files applied by hand is no longer the process.
- **Admin auth is implemented and deployed**, not just scaffolded: first-admin setup, login, and
  session verification (`/admin/auth/status|setup|login|me`), PBKDF2 password hashing via Web
  Crypto (`src/lib/auth/password.ts` — no native crypto/bcrypt/argon2 dependency, since Workers
  can't run one), and JWT sessions signed with `ADMIN_JWT_SECRET` (`src/lib/auth/adminJwt.ts`,
  7-day TTL, via `hono/jwt`). No MFA and no "invite another admin" flow yet (setup only ever
  creates the first account, then permanently refuses).
- **Admin panel listing CRUD and platform settings are now real, not mock**, as of PR #12
  (merged): `apps/backend/src/api/routes/adminItems.ts` backs `apps/admin`'s Listings/ListingForm
  screens, and `adminSettings.ts` backs the Settings screen — both replace their former
  `mockData.ts`-only implementations. `migrations/0005_items_is_paused.sql` added a pause/resume
  axis to items, independent of `status`. The public (non-admin) `items.ts` route now also returns
  `isPaused`/`status` on both the feed list and single-item responses, added so `apps/miniapp`'s
  ItemDetail screen can show a real paused state instead of a page that only fails at checkout —
  see the Mini App Frontend Status entry below for why that frontend wiring hasn't happened yet.
- **All required deploy-time config is now set for a real environment:** `MINIAPP_ORIGIN` /
  `ADMIN_ORIGIN` (CORS origins for the Mini App and Admin Panel workers), `ADMIN_JWT_SECRET`
  (Worker secret via `wrangler secret put`, not committed), and `VITE_API_BASE_URL` in both
  `apps/admin/.env.production` and `apps/miniapp/.env.production` (the real backend Worker URL,
  inlined at build time) all point at the actual deployed Workers rather than placeholders. An
  end-to-end smoke test of admin setup → login → session persistence is still outstanding.

## Mini App Frontend Status
- **Real-API wire-up is in progress, no longer starting from scratch.** `apps/miniapp/src/lib/api.ts`
  is a thin fetch wrapper (mirrors `apps/admin/src/lib/api.ts`'s pattern) that attaches the Telegram
  `initData` auth header (`Authorization: tma <initData>`, per the Tech Stack `initData` validation
  entry) on every call. Real backend calls now exist for seven of the twelve miniapp screens (see
  design.md's screen list) -- every screen that has a corresponding backend route is now wired; the
  rest are correctly still mock (no backend route exists yet). Landed across PR #13, #14, and #15
  (all merged), plus this round's Outcome wiring (see below):
  - **ItemDetail** — `GET /api/items/:id`, including `isPaused`/`status` for the paused-state UI.
  - **Feed / Watchlist** — share one `GET /api/items` fetch lifted to `App.tsx`, with a
    client-side `watchlistedIds` Set so toggling a heart in one screen reflects in the other. The
    Feed's Winner Wall is still 100% mock (`MOCK_WINNERS`) — there is no cross-item winners-list
    backend route (only a per-item `GET /:itemId/draw`), so this stays mock until one exists.
  - **Wallet** — `GET /api/wallet` (`balanceUsd`, `transactions[]`). Ticket-purchase transaction
    rows show a generic "Ticket purchase" label with no item name/quantity, since the ledger only
    stores a bare `reference_id` (the item's id), not a title or ticket count snapshot.
  - **Referral** — `GET /api/referral`, extended this round to also return a real `referredUsers`
    list (joined `users`+`referrals`, with `hasActivity` derived from real topup transactions).
    An earlier version of this screen had a fabricated "invite N more friends for the next tier"
    progress bar against a hardcoded target — removed, since no tier system exists anywhere in the
    schema; replaced with a real active-vs-joined-only split of actual referred users.
  - **Draw** — `GET /api/items/:itemId/draw`, joined with `items`/`users` so the screen can render
    which item and who won, not just draw-internal fields. Only shows the designed win-reveal UI
    for `status: "completed"`; `pending` shows a plain status message rather than a fabricated
    reveal, since no UI was designed for that state.
  - **Outcome** — `GET /api/items/:itemId/outcome` (new), covering the `refund`/`reroll` variants
    Draw's endpoint structurally can't serve: a refunded item never gets a `draws` row at all
    (`draws.status` CHECK constraint excludes `'refunded'` — see `consumer.ts`'s `refundItem`),
    so the two variants need genuinely different queries, not one shared join. The endpoint
    branches on `item.status` and returns whichever shape applies — refund (`yourTickets`,
    `refundUsd` read back from the `wallet_transactions` ledger rather than recomputed,
    `ticketsSold`/`ticketsNeeded`) or reroll (`yourTickets`, `originalOddsDenominator` =
    `item.ticket_count`, `newOddsDenominator` = `item.tickets_sold` — never modified again once a
    reroll resolves, so no extra query needed for it).
    **Reroll/Draw reconciliation (decided):** Outcome's reroll variant is now the canonical screen
    for a rerolled item, not Draw — it carries the odds-narrowing context (original vs. new odds)
    that matters more for a reroll than a bare winning-ticket reveal. Draw.tsx no longer renders
    its own status line for `rerolled`; it fetches, detects that status, and redirects to Outcome
    via an `onRerolled` callback instead, so there's a single source of truth for "what happened
    to this item" rather than two screens telling different halves of the same story.
    **Trigger:** ItemDetail's real "View result" button (replaces the old hardcoded-prop
    Outcome preview buttons and the separate "Draw result" dev-preview button) routes based on
    the item's own `status`: `completed`/`rerolled`/`sold_out`/`drawing` go to Draw (which
    internally redirects to Outcome for `rerolled`); `refunded` goes straight to Outcome, since a
    refunded item can't go through Draw's endpoint at all.
  - There is still no backend watchlist table/endpoint at all — watchlisting across the whole
    miniapp is client-side/session-only and resets on reload, independent of which screens are
    wired above.
- **Still reachable only via a dev-preview button (no backend event to hang off of yet):**
  - **ShareCard** — no image-generation backend and no purchase/win event to trigger it; still
    takes hardcoded props via a dev-only preview button on ItemDetail.
- **Confirmed correctly still mock — no backend route exists for these yet:**
  - **TopUpDetail** — no crypto/Stars/IRR top-up endpoints (see Backend Status: stubbed).
  - **Kyc** — no `kyc` route in the backend at all (see Compliance section: not yet built).
  - **ShareCard** — no image-generation backend.
  - **FirstChargeBonus** — no dedicated endpoint; triggered client-side off TopUpDetail's (mocked)
    completion, so it can't be wired for real until top-up is.
  - **Settings/Profile (miniapp)** — not really a wiring gap: profile fields come directly from
    Telegram `initData` per the Identity section above, no backend fetch needed.
  Before wiring any of these, confirm a real backend route actually exists first — don't assume
  one is needed or that mock data alone is the problem.

## Open Questions / Next Steps
- [x] Bot framework/hosting choice — Node.js + TypeScript + grammY, deployed on Cloudflare Workers
      (see Tech Stack section above)
- [x] Mini App hosting and `initData` validation implementation details — separate frontend/backend
      Workers in one monorepo (see Tech Stack section above)
- [x] Payment processor and payout/escrow model for item value + fees — platform-as-escrow via
      wallet ledger, single lister (the platform), flat $1 tickets sized to a 15%-default per-item
      margin, cash payout to winner in lieu of physical delivery, fluid margin-derived reroll
      threshold (see Trust & Fairness / Payments sections)
- [ ] Legal review of raffle/lottery regulations per launch market, and Telegram platform policy fit
- [ ] Draw randomness: verifiable/provably-fair mechanism (e.g. commit-reveal, on-chain VRF, or
      trusted third-party RNG)
- [ ] Referral code format: raw Telegram user ID vs. short encoded/obfuscated code in the deep link
- [ ] Referral abuse prevention details (fraud detection for fake/bot-farm referrals)
- [x] Admin panel login/password auth mechanism — PBKDF2 (Web Crypto) password hashing, JWT
      sessions (7-day TTL, `hono/jwt`), first-admin-only setup endpoint that permanently refuses
      once an admin exists (see Backend Status above). MFA and an "invite another admin" flow are
      still open, not yet designed.
- [x] Admin panel listing CRUD and platform-settings routes — real, backend-wired as of PR #12
      (see Backend Status above); no longer mock-data-only in `apps/admin`.
- [ ] Admin panel remaining implementation: exact guardrail thresholds/copy for risky margin or
      ticket-count overrides, and which other settings (beyond per-item pricing) belong in the
      panel.
- [x] Localization implementation: DONE for its decided scope. RTL layout strategy is CSS logical
      properties (not mirrored component variants); string storage is an in-code TS dictionary
      (`apps/miniapp/src/lib/i18n.tsx`). All 20 screens are built and every miniapp screen is wired
      to `useLanguage()` with no hardcoded English remaining. Persian numeral formatting is
      implemented (`Num`/`OddsText`/`toPersianDigits`). Admin Panel is explicitly excluded from
      localization (decided: internal-only surface, stays English). An AI-assisted Persian QA pass
      found no errors (see Localization section above); human native-speaker sign-off still
      recommended before launch.
