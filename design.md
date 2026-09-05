# UI/UX Design Plan — Raffle App (Telegram Mini App)

Design is our weak spot — this doc tracks screen-by-screen design work, iterated one at a time.
Each screen gets mocked up, revised until approved, then marked done below.

## Design Principles (draft — revisit after first screen)
- Mobile-first, Telegram Mini App constraints (theme colors should respect Telegram's light/dark
  `themeParams` where possible, no reliance on hover states, thumb-reachable primary actions)
- Animated but not gimmicky — motion should reinforce trust (fairness of the draw) and urgency
  (countdown/progress), not just decoration
- Odds/pricing must be legible at a glance — this is a trust-sensitive product, clarity beats cleverness

## Screens to Design

1. [x] **Marketplace feed** — browse items, see photo, price/ticket, odds, countdown/progress at a glance (approved)
2. [x] **Item detail** — full photos/description, ticket purchase flow, odds transparency, watchlist toggle (approved)
3. [x] **Draw / winner animation** — the live draw moment (spinning/reveal), winner announcement (approved; reveal state designed, live spin/countdown state still TBD when built since motion can't be mocked statically)
4. [x] **Wallet / top-up** — balance, crypto + IRR top-up flows, transaction history (approved)
5. [x] **Referral screen** — referral link, tiered reward status, referred users' activity (approved)
6. [x] **Winner wall** — past winners feed, social proof (approved)
7. [x] **Bot `/start` message** — intro + Terms & Conditions + "I Agree" + launch Mini App button (approved)

## Status
Batch 1 (7 screens) and batch 2 (screens 8–13) all approved. Tech stack is now decided (see
plan.md). A batch 3 gap has since opened: plan.md added an Admin Panel (separate login/password
auth, per-item listing creation with ticket price/margin/count overrides, guardrails) that has no
design yet — see "Screens to Design — Batch 3" below. Also note: plan.md's pricing model changed
since batch 1/2 were designed (flat $1 tickets sized to a 15%-default margin per item, fluid
margin-derived reroll threshold, replacing the earlier ~1%-of-item-value ticket pricing and the
flat 80% reroll threshold) — screen 12's threshold copy below has been corrected to match; other
screens weren't affected since they never hardcoded the old numbers into their layouts, only screen
12's written pattern notes referenced the old 80% figure directly.

## Screens to Design — Batch 2 (gaps found vs. plan.md)

8. [x] **Watchlist** — saved items list, referenced as a bottom-tab destination in screen 1 but
       never actually designed (approved, includes empty state)
9. [x] **Top-up detail / confirm flow** — what happens after tapping a top-up method in the wallet
       screen (approved: crypto deposit address/QR with asset tabs, IRR gateway picker + amount entry;
       Telegram Stars has no custom screen, launches Telegram's native invoice sheet directly)
10. [x] **KYC / age verification flow** — flagged as a compliance requirement in plan.md; also the
       thing that gates the "verified" segment in the referral tier progress bar, so it's a real
       functional gap, not just nice-to-have (approved: submission form + three status states)
11. [x] **First-charge bonus moment** — no screen/state currently shows this bonus being granted
       to a new user on their first payment (approved: one-time modal with balance breakdown)
12. [x] **Auto-refund / reroll outcome** — no state exists for "this item didn't sell enough
       tickets by its deadline" (approved: two variants, refund and reroll, split by 80% threshold)
13. [x] **Social share card** — the auto-generated shareable image for a ticket purchase or a win,
       shared via Telegram's forward/share sheet (approved: purchase + win variants)

Note: licensing/legal review, sanctions/AML posture, and draw-result-to-channel posting from
plan.md are backend/legal/ops concerns, not UI — intentionally out of scope for this file.

## Screens to Design — Batch 3 (gap opened by Admin Panel addition to plan.md)

14. [x] **Admin login** — separate login + password form, intentionally not Telegram-`initData`-based;
        needs its own visual language decision since it's the one surface outside the Mini App/bot
        (approved: neutral non-accent CTA, plain lock icon, inline validation)
15. [x] **Listing create/edit form** — item photos/description plus the new per-item economics
        fields: ticket price (default $1), margin % (default 15%), ticket count (derived, but
        overridable), read-only computed reroll threshold, non-blocking guardrail warning for risky
        overrides, and a read-only toman-equivalent display computed from the platform rate — the
        rate itself is edited only on screen 18, not here (see "Resolved" note below; approved)
16. [x] **Admin listing dashboard** — scope confirmed: admin panel is multi-page (Overview /
        Listings / Settings top nav, pill-tab style), this screen is the Overview page (approved:
        platform-wide stat cards — total users, all-time tickets sold, active listings, 30-day
        revenue — plus a listings list below with live ticket-sold progress bars and inline
        edit/pause-resume controls per row).
17. [x] **Admin listings management** — the Listings tab (full listing management beyond the
        Overview summary rows): search field, status filter pills (All/Active/Paused/Ended),
        compact "New listing" button, and a full row-list of every listing reusing screen 16's
        row pattern exactly (title + edit/pause-resume icons, progress bar, tickets-sold/total +
        margin caption), plus an empty state for a filtered-to-nothing view (approved).
18. [x] **Admin settings** — the Settings tab (platform-wide config): exchange rate card
        (USD→toman rate, manual entry, last-updated-by/when note reinforcing it's not a live feed)
        and a new-listing-defaults card (ticket price, margin %, explicitly scoped to apply only
        to new listings since existing ones can already override at creation) with inline-validated
        save (approved).

## Screens to Design — Batch 4 (toman display retrofit)

plan.md now calls for a toman-equivalent price shown alongside USD everywhere a price appears, not
just in admin (see Payments — Wallet Top-Up section). These batch 1/2 screens were approved before
that requirement existed and need a pass to add it:

17. [x] **Marketplace feed** (screen 1) — price/ticket line needs a toman-equivalent added
        (approved: muted line under the price/odds row on each card)
18. [x] **Item detail** (screen 2) — the item value / per-ticket stat-pair mini-cards need a toman
        line under each USD figure (approved: also extended to the purchase CTA total, not just the
        two stat cards)
19. [x] **Wallet / top-up** (screen 4) — hero balance card needs a toman-equivalent under the USD
        balance (approved). IRR top-up detail (screen 9) already collects a toman amount at the
        gateway step so needs no change.

Not a new visual language, just extending the existing stat-pair / mini-card pattern with a second,
muted toman line — same treatment used in screens 14/15 above.

## Screens to Design — Batch 5 (Persian + English localization, RTL) — DONE for the decided scope

plan.md calls for a bilingual app (Persian + English, user-toggleable) — see plan.md
"Localization" section. Pre-scoping questions are resolved, and the screen-by-screen RTL/Persian
retrofit is complete for every miniapp screen. The Admin Panel is explicitly excluded from this
scope (decided: internal-only surface, stays English/LTR).

- All approved screens (1-19, batches 1-4, plus 16-18) were designed English/LTR-only, before this
  requirement existed. Adding Persian means an RTL layout pass, not just translated strings —
  mirrored nav direction, icon placement (back arrows, chevrons currently used for expand/collapse
  on screens 4 and 9), text alignment, and numeral direction all need per-screen review.
- **Language-toggle placement (decided):** lives on a new settings/profile screen (not yet designed
  as a screen — this is itself a new screen to add to the retrofit scope, likely reachable from the
  bottom tab bar's Profile tab, which currently has no destination screen designed).
- **Font (decided):** Vazirmatn for Persian text — open-source (SIL license, no commercial licensing
  friction), built for UI/web use with a full weight range, pairs cleanly alongside the existing
  Latin type system. Rejected: IRANSans (more restrictive commercial licensing), system font stack
  (inconsistent Farsi rendering across Android/iOS/Telegram's in-app browser).
- **RTL layout strategy (decided):** CSS logical properties (`margin-inline-start`, `padding-inline-end`,
  logical `text-align`, etc.) rather than explicit mirrored component variants per screen — one
  codebase auto-mirrors under `dir="rtl"` instead of maintaining two parallel layouts that can drift
  out of sync as screens change. Caveat: content that must stay LTR regardless of layout direction
  (monospace addresses, draw seeds, USD figures) needs an explicit `dir="ltr"` override per element —
  this is a per-element exception on top of the logical-properties approach, not a competing strategy.
- **Retrofit progress: complete.** Every miniapp screen (Feed, ItemDetail, Draw, Wallet, Watchlist,
  Settings/Profile, Referral, TopUpDetail, Kyc, FirstChargeBonus, Outcome, ShareCard) is wired to
  the i18n dictionary via `useLanguage()`, with no hardcoded English strings remaining. Multiple
  RTL/bidi bug-fix passes have run across this retrofit:
  - Numeric content (odds labels, ticket counts) rendered without the `<Ltr>` wrapper and scrambling
    under RTL (Feed's "Live now" list, ItemDetail's stats box, the Feed hero card) — fixed.
  - A dictionary-function anti-pattern in ItemDetail's buy button (pre-concatenating a ticket count
    into a translated string instead of composing a plain `<Ltr>` number with a separate word
    string) — fixed and established as the pattern to avoid; no recurrence found anywhere else in
    the codebase on later review.
  - A hardcoded "Quantity" label, a non-flipping back arrow, and a low-contrast button on Draw —
    fixed.
  - Watchlist's header ("Watchlist." title, "Saved raffles" label) was hardcoded English — fixed
    (wired into the dictionary, en+fa).
  - A later, broader class of bug: `textAlign: "left"`/`"right"` hardcoded instead of the logical
    `"start"`/`"end"`, found in the back buttons of Referral, ItemDetail, TopUpDetail, and Kyc, plus
    the Feed hero countdown block — fixed. This slipped past the earlier passes because those
    focused on `<Ltr>`-wrapping and dictionary wiring, not hardcoded physical-direction CSS.
  - An AI-assisted linguistic QA pass over the full Persian dictionary found no grammar errors or
    translation artifacts; a human native-speaker sign-off is still recommended before launch.
- **Settings/profile screen (screen 20) — designed and approved** (see "Screens to Design — Batch 5
additions" and pattern notes below). Closes the Profile tab's prior dead end.
- Resolved: screen 18's "new listing defaults" card (ticket price, margin %) is confirmed in scope —
  plan.md's Admin Panel section now lists it as a platform-wide setting alongside the USD→toman
  rate (see plan.md Admin Panel section). No design change needed; the screen already matched.
- Resolved: screen 15's original bullet called for an "admin-editable USD→toman rate field" on the
  listing form itself, alongside screen 18 already owning that same rate as a platform-wide setting
  — two editable copies of the same rate risked silent drift (edit it on a listing, Settings still
  shows the old value, or vice versa). Decision: the rate has exactly one editable home, screen 18's
  Exchange rate card. Screen 15 keeps a toman-equivalent line but it's read-only, computed live from
  the platform rate, with a small note pointing to Settings to change it. Screen 15's bullet above
  updated to match; implemented as of the admin-panel-screens branch.
- Numeral formatting (Persian numerals alongside toman/USD figures) is implemented: a `<Num>`/
  `<OddsText>`/`toPersianDigits` set converts genuine numeric quantities to Persian digit glyphs,
  applied across Feed, ItemDetail, Draw, Wallet, Referral, TopUpDetail, FirstChargeBonus, Outcome,
  and ShareCard. No longer an open question in plan.md.
- **Odds display changed from a "1 in N" ratio to a percentage (decided), app-wide, both languages.**
  `OddsText` used to compose "1 in N" (e.g. "1 in 850" / "۱ در ۸۵۰") by baking a translated connector
  word ("in"/"در") inside the same `<Num dir="ltr">` isolate as the two numbers — a bidi bug: it
  reads fine on its own, but the reading order scrambles once that block sits inside the page's
  surrounding RTL flow (confirmed on-device). A translated word must never sit inside a `Num`/`Ltr`
  isolate together with numbers — only digits and neutral punctuation (`%`, `/`, `:`, `.`) are safe
  there. Fixed by rendering `100/n` as a percentage instead (adaptive precision: 2 decimals under
  1%, 1 decimal under 10%, whole number above), which only ever puts digits + `%` inside the
  isolate — the same safe pattern already used for `progressPct`/ticket-count displays. Every
  screen showing odds (Feed hero card, ItemCard, ItemDetail, Outcome, ShareCard) now shows a
  percentage rather than a ratio; call sites were unaffected since `OddsText` owns the formatting.
- **Follow-up sweep found the same bug class in the countdown display, fixed.** `formatCountdown`
  built a single string like `${days}${daysShort} ${hours}${hoursShort} ${left}` and every call site
  wrapped the whole thing in one `<Num>` isolate — but `daysShort`/`hoursShort`/`minutesShort`/
  `secondsShort`/`left` are full translated words under fa (" روز", " ساعت", " دقیقه", " ثانیه",
  "مانده"), not neutral abbreviations, so this was the identical anti-pattern to the odds bug above,
  just not yet found when that pass was done. Fixed the same way: replaced the string-returning
  `formatCountdown` with a `Countdown` component that gives each number its own `<Num>` isolate and
  renders translated words outside any isolate. Used by Feed's hero clock and ItemDetail's granular
  countdown. This closes out the "broader sweep for other Num/Ltr word-mixing sites" item that was
  left open after the odds fix — no further instances found on this pass.

## Screens to Design — Batch 5 additions

20. [x] **Settings / profile** — new screen hosting the language toggle decided above; also closes
        the bottom tab bar's Profile tab, which previously had no destination (approved).

## Approved Patterns (from Marketplace feed, screen 1)
- Card layout: photo placeholder on top, info block below, 12px radius, hairline border
- Info hierarchy per item: title + time-left on top row, price/ticket + odds as one secondary line,
  progress bar (tickets sold) directly below, tickets-sold count + watchlist heart on bottom row
- Progress bars: 6px height, accent fill, track in --surface-1
- Bottom tab bar: Feed / Watchlist / Wallet / Profile, icon + 11px label, active = text-primary,
  inactive = text-muted
- Icons: Tabler outline set throughout
- Keep this pattern (card structure, info hierarchy, tab bar) consistent across all screens

### Item detail, screen 2
- **Design gap, opened this session, not yet resolved:** the backend now returns `isPaused`/
  `status` on this screen's item response (see plan.md's Mini App Frontend Status entry), and
  ItemDetail is expected to render a distinct "paused, check back later" state — buy CTA
  disabled/hidden, countdown replaced or annotated — instead of the normal live-purchasable layout
  below. No mockup exists for that state yet; it was never designed because the pause/resume axis
  (migrations/0005) postdates this screen's original approval. Needs a quick pattern decision
  (closest precedent: screen 12's flat/neutral surface-1 treatment for non-outcome states, or the
  KYC "needs resubmission" plain-danger-icon-no-circle treatment) before or during next session's
  frontend wiring work, rather than improvising it ad hoc in code.
- Stat pairs (item value / per ticket) as two side-by-side mini-cards, --surface-1 bg, 12px label
  above 15px/500 value
- Ticket quantity stepper: minus/plus icon buttons flanking a centered count
- Primary CTA: full-width accent button, verb + live total ("Buy 5 tickets · $5.00")
- Secondary actions (watchlist) as a quiet text+icon link below the CTA, not another button
- Time-left as a small accent badge overlaid on the photo (top right)

### Draw / winner, screen 3
- Result card centered, icon-in-circle (bg-success tint) as the focal point instead of photo
- Winner identity as the largest text after the icon, item context as a smaller line above it
- Facts (winning ticket, total tickets, draw seed) as a label/value list inside a nested --surface-1
  block, draw seed in monospace to read as verifiable data not decoration
- "Verify this draw" as a quiet ghost button, not competing with the primary CTA
- Primary CTA ("Back to feed") stays full-width accent button per established pattern

### Wallet / top-up, screen 4
- Balance as a hero card: large centered number, small label above, top-up CTA as a compact
  (not full-width) accent button directly beneath it
- Payment methods as expandable list rows: icon, title + description, chevron affordance
  (rotated chevron-down used for "expand sideways", consistent icon language)
- Method list (updated): USDT (TRC20), BNB (BEP20), Telegram Stars, Iranian Rial. USDT/BNB/IRR use
  chevron-down (expands inline); Telegram Stars uses ti-external-link instead, since it hands off
  immediately to Telegram's own native payment sheet rather than expanding inline — the icon change
  signals a different interaction, not just a different asset
- Transaction history as a bordered row list (list pattern), not cards — dense financial data
  reads better as rows; amount color-coded (text-success for credits, text-primary for spend)
- Section labels ("Top-up method", "Transaction history") as 13px text-secondary, no card wrapper

### Referral screen, screen 5
- Referral link card: monospace link text in text-accent, centered, share CTA below
- Quick stats (referred / earned) as two side-by-side mini metric cards, matching item-detail
  stat pair pattern
- Tier progress bar is SEGMENTED, not single-fill: solid fill-accent segment = referrals who
  verified KYC or topped up wallet (the ones that count toward the tier), lighter bg-accent
  segment = referrals who only started the bot but haven't converted yet
- Segmented bar always paired with a small dot-legend below (solid dot + label + count, tint dot
  + label + count) so the two segments are unambiguous, and helper copy specifies the tier target
  counts verified referrals only
- Referred users list: avatar-initial circles (bg-accent tint) + handle + activity note, same row-
  list pattern as wallet transaction history

### Top-up detail / confirm flow, screen 9
- Crypto (USDT, BNB): asset tabs above the deposit block (pill-style, active = bg-accent/text-accent,
  inactive = surface-2 + border) so switching assets doesn't require leaving the screen; each asset
  shows its own QR, network label (TRC20 for USDT, BEP20 for BNB), and address — the network label
  sits directly above the address to prevent misdirected sends
- Address row: monospace truncated address + copy icon, same visual language as the referral link
  card (screen 5) so "this is copyable data" reads consistently across the app
- No confirm button on the crypto screen — replaced with a passive bg-accent status row ("Waiting
  for on-chain confirmation") since the app can't do anything until the chain confirms; a fake
  button here would overpromise control the app doesn't have
- IRR: the one screen with a text-entry amount field, plus a gateway picker styled as radio rows
  (ZarinPal pre-selected, filled check vs. empty circle for selection state) since users choose
  a specific local gateway; primary CTA names both destination and amount before the redirect
  ("Continue to ZarinPal · 500,000 IRR") so the handoff isn't a surprise
- Telegram Stars: intentionally has no confirm screen of its own — tapping it in the wallet list
  launches Telegram's native `sendInvoice` (XTR currency) payment sheet directly

### KYC / age verification flow, screen 10
- Submission form: date of birth field, ID type as pill tabs (Passport / National ID, same tab
  pattern as the crypto asset selector on screen 9), dashed-border upload slot with camera icon
  and a one-line hint of what to photograph
- Intro line states the requirement plainly and sets a time expectation ("Required to buy tickets
  and receive payouts. Takes about 2 minutes.") rather than just presenting a form cold
- Privacy reassurance as a small muted line under the submit button, not a legal wall of text
- Status has three states, all in the same surface-2 card shape for consistency:
  - Under review: plain clock icon, no circle treatment, sets a time expectation and says
    notification will come automatically
  - Verified: icon-in-circle (bg-success tint) as the focal point — same positive-outcome pattern
    as the draw/winner reveal (screen 3), reserved for genuine good news only; copy explicitly
    ties back to unlocking ticket purchases and the referral tier's verified segment
  - Needs resubmission: plain danger-colored icon (no circle, to avoid implying a positive result),
    copy names the specific problem and fix ( "too blurry... try again in good lighting") rather
    than a generic failure message, paired with a compact resubmit CTA

### First-charge bonus moment, screen 11
- Modal, not a toast — fires exactly once per user (their first successful top-up of any kind),
  so it earns a dedicated interruption rather than a passing notification that's easy to miss
- Icon-in-circle uses bg-accent (not bg-success) — deliberately distinct from the KYC-verified
  circle treatment; this is a promotional moment, not a confirmation of correctness, and the two
  shouldn't look identical
- Balance breakdown (top-up amount / bonus amount / new total) as a nested surface-1 block, same
  label/value list pattern as the draw/winner facts list — makes the bonus math legible instead of
  just asserting "you got a bonus"
- No confetti, no motion flourish — stays within the app's own principle that animation reinforces
  trust/urgency, not marketing decoration
- Single "Continue" CTA dismisses back to wallet, no secondary action needed

### Auto-refund / reroll outcome, screen 12
- Threshold rule (also in plan.md, since updated): reroll threshold is computed per item from that
  item's margin (`ceil(100 / (1 + margin))`), not a flat number — at the 15% default margin this is
  87%. Tickets sold at/above the item's threshold -> reroll; below it -> full refund. The screen
  itself doesn't hardcode a percentage anywhere in copy or layout, so no visual change is needed —
  just noting the underlying rule here matches plan.md's fluid-threshold model, not the earlier flat
  80% figure. Same card shape and gray (surface-1, not accent/success) icon-in-circle for both
  variants — neither is a win or a bonus, so both stay visually flat/neutral, distinct from
  the draw/winner reveal (screen 3) and first-charge bonus (screen 11) circle treatments
- Refund variant: ti-rotate icon, headline "Not enough tickets sold", copy leads with the plain
  reason before the mechanic ("didn't reach its minimum... refunded to your wallet"), breakdown
  block shows the buyer's ticket count, refund amount (+credits, text-success), and tickets-sold-
  vs-needed so the outcome isn't arbitrary-feeling
- Reroll variant: ti-refresh icon, headline "Draw proceeding with fewer tickets", copy explicitly
  reframes the outcome as a benefit ("everyone's odds just improved"), breakdown block shows the
  buyer's ticket count, original odds, and new odds (new odds in text-success — the genuinely good
  part of this outcome)
- Both end in a single CTA ("Back to feed" / "Got it") dismissing the state, no secondary action

### Social share card, screen 13
- First screen that's an exported image, not app UI — square (1:1) aspect ratio, since that's the
  safest default for how Telegram's forward/share sheet previews an inline image
- Purchase variant: quiet tone, no celebratory color — photo placeholder, "I just entered to win"
  + item name + odds. It's a participation claim, not an achievement, so it stays visually flat
  like the rest of the app's non-outcome states
- Win variant: the one place bg-success fills a large block instead of just a small badge or icon
  circle — reserved for the single unambiguously-good moment, echoing the same success-green used
  in the KYC-verified (screen 10) and draw-winner (screen 3) states
- Both cards carry an app/bot wordmark bottom-right for brand recognition when forwarded
- No link or QR baked into the image itself — a static image can't be clickable, so the actual
  item/referral link should travel as text alongside the image in the share message, not on it

### Listing create/edit form, screen 15
- Single raised card (surface-2, hairline border), same card-as-whole-screen treatment as the
  admin login form (screen 14) and settings/profile (screen 20) — this is a single-purpose form,
  not a multi-section page, so one card reads cleaner than sectioned blocks
- Economics fields (item value, margin %, ticket price, ticket count) as 2-col field grids, same
  grid pattern as screen 18's new-listing-defaults card, so the two forms' number-entry areas read
  as one system
- Ticket count field shows the derived value by default with a muted caption underneath stating
  the formula, but remains directly editable — an override is visually distinguished by relabeling
  the field ("Ticket count (overridden)") rather than a separate control, keeping one field instead
  of two competing inputs
- Reroll threshold shown read-only in a nested surface-1 label/value block, same block pattern as
  the draw/winner facts list (screen 3) and first-charge bonus breakdown (screen 11) — reinforces
  "this is computed, not entered" the same way those screens use the pattern for "this is fact, not
  editable copy"
- Guardrail warnings (low margin, override below the derived count) use a quiet inline banner
  (warning-triangle icon + one line of copy in a surface-1 block) rather than a blocking dialog —
  matches plan.md's "warn, don't necessarily hard-block" guardrail philosophy
- Toman-equivalent is a **read-only** line inside the same reroll-threshold surface-1 block,
  computed live from the platform USD→toman rate, with a one-line note pointing to Settings (screen
  18) to change the rate itself — see the Batch 3 "Resolved" note above for why this isn't a second
  editable rate field on this form

### Admin listing dashboard, screen 16
- Top page nav: pill tabs (Overview / Listings / Settings), same pill-tab visual language as the
  crypto asset tabs (screen 9) and KYC id-type tabs (screen 10) — active tab uses underline +
  text-primary weight-500 here instead of the bg-accent pill fill, since this is dense admin chrome
  not a consumer picker; keep consistent within the admin panel specifically
- Platform stats as a 2x2 metric-card grid (users, tickets sold, active listings, revenue) —
  standard metric-card treatment (surface-1 bg, muted 13px label above, 24px/500 number below),
  each label paired with a small leading icon for quick scanning
- Listings section: row-list pattern (not cards, matching wallet transaction history/screen 4)
  since this is dense operational data — title + inline icon-button controls (edit, pause/resume)
  on top row, progress bar below, tickets-sold/total + margin as a muted caption line underneath
- Progress bar reuses the screen 1 pattern (6px, accent fill, surface-1 track) for active listings;
  a paused listing swaps the fill to text-muted instead of accent — color signals status (active
  vs. paused) here, not just literal progress, so a stalled bar doesn't read as "still selling"
- "New listing" as a small compact button (not full-width) next to the section label, routes to
  screen 15's create/edit form

### Admin listings management, screen 17
- Reuses screen 16's row-list pattern exactly (title + edit/pause-resume icons, progress bar,
  tickets-sold/total + margin caption, paused = text-muted fill) so the Overview and full-management
  views read as the same system, not two designs
- Search field (icon-prefixed input) plus status filter pills (All/Active/Paused/Ended) above the
  list — pill style here is a plain toggle-group, distinct from both the consumer bg-accent-fill
  tabs (screens 9/10) and the admin underline page-nav (screen 16), since this is a third kind of
  control (multi-option filter, not a 2-state page/asset switch)
- "New listing" stays a compact button next to the search/filter row, same non-full-width treatment
  as screen 16, routing to screen 15's create/edit form
- Empty state (filtered to nothing): single centered muted line, no icon/illustration — this is a
  transient filter-mismatch state for admin operators, not a first-use empty state, so it doesn't
  need the fuller empty-state treatment used on screen 8's watchlist

### Admin settings, screen 18
- Two stacked surface-1 cards, not a form wall: "Exchange rate" and "New listing defaults" as
  separately labeled sections (13px text-secondary label above each card), consistent with the
  section-label pattern from wallet (screen 4)
- Exchange rate card: single USD-to-toman field with inline currency labels either side of the
  input, plus a muted caption stating who/when it was last updated and explicitly noting it's
  manual, not live-fed — surfaces plan.md's manual-rate rationale directly in the UI rather than
  leaving it undocumented for the admin operator
- New-listing-defaults card: ticket price + margin fields side by side (2-col grid), muted caption
  clarifies these only seed new listings and existing ones can already override at creation, so an
  admin doesn't mistake this for a retroactive platform-wide change
- Single full-width save button, inline validation (danger-colored text below the field, matching
  the widget system's validation rule) instead of a blocking disabled state — consistent with the
  admin login form's (screen 14) inline-validation approach rather than KYC's (screen 10) resubmit-
  after-the-fact pattern, since this is a single low-stakes settings save

### Settings / profile, screen 20
- Single raised card (surface-2, hairline border) holding the whole screen, not a row-list page —
  this is a short, low-density screen so one card reads cleaner than several sectioned blocks
- Header: avatar-initial circle (bg-accent tint) + display name + @handle, same avatar pattern as
  the referral screen's referred-users list (screen 5)
- KYC status shown as a quiet read-only row (icon + label + status word in text-success/muted/danger
  matching screen 10's three states) — tapping it routes to screen 10's flow rather than editing
  inline here
- Language toggle: segmented pill control (English / فارسی), bg-accent fill on the active side —
  same active-state treatment as the crypto asset tabs (screen 9) and KYC id-type tabs (screen 10),
  reused here as the two-option language switch that drives the app's `dir="ltr"`/`dir="rtl"` state
- Links section (referral program, terms and conditions, support): plain row-list, icon + label +
  trailing chevron-right, same row pattern as wallet transaction history (screen 4) but navigational
  rather than data
- Deliberately does not duplicate wallet balance or referral stats — those stay owned by their own
  screens (4 and 5); this screen links out rather than mirroring their data

### Watchlist, screen 8
- Reuses the marketplace feed card pattern exactly (screen 1) — watchlist is the feed filtered to
  saved items, not a distinct visual language
- Heart icon is filled/accent (vs. outline on the main feed) to signal "tap to remove", same icon
  rather than a new affordance
- Empty state: centered icon (outline heart, text-muted) + short headline ("Nothing saved yet") +
  one-line body + quiet text-link CTA back to the feed — invitation tone, no card wrapper, follows
  CDS empty-state copy convention (name the space, explain it, verb CTA)

### Winner wall, screen 6
- Compact horizontal rows, not the full item-card pattern — this screen prioritizes scanability
  and volume over detail
- Row layout: small square thumbnail (40px, 8px radius) + item name/winner on the left, timestamp
  + odds right-aligned on the right
- No progress bars or CTAs here — purely a trust/social-proof feed, kept deliberately quiet

### Bot /start message, screen 7
- Rendered as a native Telegram chat bubble (rounded, bottom-left corner squared to 4px, avatar
  circle to the left) — not a Mini-App-style card, since this literally is a Telegram message
- Copy: one short welcome line, one line covering the fairness claim + inline T&C link, no wall
  of legal text in the bubble itself
- Actions live below the bubble, indented to align with it: primary full-width accent button
  ("I agree, open app") launches the Mini App; secondary quiet text button ("Read terms first")
  for anyone who wants to review before agreeing
- This is the only screen that departs from the --surface-1/--surface-2 card system, since it's
  chat UI, not app UI — intentional exception, don't carry chat-bubble styling into app screens

## Process
- Design one screen at a time in-conversation (via visual mockup)
- Iterate until approved
- Once approved, note key decisions here (layout, colors, key interaction patterns) so later
  screens stay consistent
- Move to next screen
