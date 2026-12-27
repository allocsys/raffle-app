# Raffle Hub — Product Plan (27 Dec 2026)

> This file is the single source of truth for all agents. Tick boxes as work lands;
> do not invent parallel lists. Supersedes the old single-shop plan (git history has it).
> Best-practices programme (30/30) is complete and merged — its invariants below still apply.

## Vision

Raffle infrastructure for Telegram channels. Channel admins request **sponsored raffle
campaigns** through our Mini App; we run the raffle (tickets, wallet, verifiable draw,
payout), they bring distribution (their subscribers). Every campaign onboards new users
into our wallet ecosystem, where our own platform raffles also live.

Two-sided trust pitch: users trust us (escrowed prize, commit-reveal draw, real payouts),
admins trust us (we handle money/draw/support, they earn a revenue share).

## Product model

### Campaign types (v1: sponsored raffle only)
- **Sponsored raffle**: channel admin funds the prize escrow upfront; users buy tickets
  with wallet balance (USD ledger, toman converts at locked rate, Stars); winner paid
  prize cash value into wallet automatically at draw. Subscriber giveaways (free entry,
  join-gated, flat fee) are a later phase — not v1.

### Roles
- **User**: browses feed (platform + sponsored campaigns), buys tickets, wins, withdraws.
- **Channel admin (sponsor)**: verified channel owner/admin; requests campaigns, funds
  escrow, promotes campaign link in channel, earns revenue share, withdraws earnings.
- **Platform admin (Joe)**: approves/rejects campaign requests, reviews escrow receipts,
  moderates, sets economics, manual payouts/KYC/withdrawals as today.

### Economics (defaults, platform-admin tunable)
- Ticket price flat $1 (existing). Ticket count = ceil(prize_value x (1+margin) / price).
- Reroll/refund threshold as today: draw if threshold met, else full refunds.
- **Escrow**: sponsor deposits prize value (+ platform fee if set) before campaign goes
  live. No escrow, no campaign. Escrow is a ledger hold, never spendable balance.
- **Revenue split (decided 27 Dec 2026)**: sponsored margin **30%** (platform items stay
  15%). Ticket revenue **first reimburses sponsor escrow** up to prize value; surplus
  above prize splits **50/50** sponsor/platform. Example $100 prize: 130 tickets,
  threshold 100 (= prize/ticket price, existing code economics.ts); sellout $130 ->
  sponsor $100 back + $15, platform $15, winner $100 from escrow. At threshold only
  ($100): sponsor fully reimbursed, net $0, platform $0. Sponsor only loses if admin
  ends early below threshold with draw forced (see scenarios) — never by default. Credited at draw completion, never on refund.
  Settings-driven, snapshot-locked at campaign approval.
- On refund (threshold missed): buyers refunded in full, escrow returned to sponsor
  in full, **listing fee $0 v1** (decided), no sponsor share.
- On draw: winner credited prize from escrow; sponsor share credited; platform keeps rest.

## Core flows

### 1. Become a sponsor
1. User opens "For channels" / Sponsor hub in Mini App.
2. Submits channel link/username. Verification (must prove admin):
   - Preferred: add @MadRafflebot as channel admin -> bot checks via getChatMember /
     getChatAdministrators that requester is admin/creator and bot can read members.
   - Fallback: post a one-time verification code in channel -> bot reads it.
3. Platform admin approves sponsor (or auto-approve if bot-verified, Joe decision).
4. Sponsor profile: channel name/avatar/subscriber count (bot-fetched, refreshed),
   campaigns run, total prizes paid, rating/trust badges.

### 2. Request a campaign
1. Sponsor form: prize title/description/image, prize cash value USD, duration,
   optional start time, category/tags, channel post text preview.
2. System quotes: ticket count, threshold, escrow due, sponsor share %, projected earnings.
3. Sponsor submits -> status `pending_review`. Platform admin approves/rejects with note.
4. Approved -> `awaiting_escrow`: sponsor deposits escrow (manual receipt / wallet
   balance / Stars, same rails as top-ups). Admin confirms receipt -> escrow locked.
5. Escrow locked -> campaign `live` in feed + sponsor gets share link / deep link +
   ready-to-post channel message (with campaign card image).
6. Live: ticket sales as today; sponsor dashboard shows sales, entries, time left,
   projected share. Sponsor can pause? No — pause/end stays platform-admin only v1
   (sponsor can request end; admin executes draw-or-refund).
7. End: existing deadline/draw machinery. Winner paid from escrow, sponsor share
   credited, notifications to buyers/sponsor/winner, results page public.
8. Refund path: threshold missed -> buyers refunded, escrow released back to sponsor.

### 3. User side
- Feed mixes platform + sponsored campaigns; sponsored card shows channel avatar/name,
  "Sponsored" label, escrowed badge, prize, progress, countdown, odds.
- Campaign detail: sponsor profile link, past campaigns/prizes paid, draw fairness
  (seed hash), rules. Buy flow unchanged (idempotency, limits, ban checks).
- Winners feed shows sponsor campaigns too.

### 4. Platform admin
- Queues: sponsor applications, campaign requests, escrow receipts (reuse reviews pattern).
- Sponsor management: list/detail, campaigns, earnings, ban sponsor (blocks new
  campaigns; live campaign handling = admin decision, escrow protected).
- Economics settings: sponsor share %, listing fee, min/max prize, min duration,
  auto-approve toggles. Audit-logged like everything else.

## Trust & anti-scam (non-negotiable)
- Escrow before live; prize payout never depends on sponsor honesty after launch.
- Verified channel ownership; campaign displays real channel identity.
- Commit-reveal draw (existing), public result + seed reveal.
- Sponsor cannot buy tickets in own campaign (self-dealing block), cannot edit prize/
  economics after escrow lock, cannot cancel live campaign unilaterally.
- Caps (decided 27 Dec 2026, tunable): prize **$10-$1,000**, duration **1-14 days**;
  new sponsor max **$200 prize + 2 campaigns/week** until first successful draw, then
  $1,000 / 5 per week. Manual review of sponsors + campaigns v1 (no auto-approve).
- Banned user/sponsor enforcement on money paths (existing ban system extends).
- All money movements ledger entries with types: escrow_hold, escrow_release,
  escrow_payout, sponsor_share, listing_fee. Idempotent, exactly-once, audited.

## Data model (new/changed)
- `sponsors`: user_id FK, channel_id, channel_username, title, avatar_url,
  subscriber_count, status (pending/verified/rejected/banned), verified_at, verify_method.
- `campaigns`: sponsor_id FK nullable (null = platform item), item_id FK or campaign
  fields on items — decide in build (prefer extending items with sponsor_id + escrow
  fields to reuse draw/ticket machinery; document choice here when made).
- Escrow: ledger holds + `escrow_status` (none/awaiting/locked/released/paid_out),
  escrow_amount_usd, escrow_receipt ref, reviewed_by/at.
- Sponsor share: share_bps snapshot at approval (rate-lock principle: economics locked
  at campaign approval, never fluid), share_credited_at.
- Migration additive/idempotent, next number in sequence.

## API sketch (contracts finalized in build, additive)
- Sponsor: `POST /api/sponsor/apply`, `GET /api/sponsor/me`,
  `POST /api/sponsor/campaigns`, `GET /api/sponsor/campaigns`,
  `GET /api/sponsor/campaigns/:id/stats`, `POST /api/sponsor/campaigns/:id/escrow`.
- Public: item/campaign payload gains `sponsor: {channelTitle, username, avatarUrl,
  subscriberCount, campaignsRun, prizesPaidUsd} | null`, `escrowed: boolean`.
- Admin: `GET/POST /api/admin/sponsors...`, campaign review queue under
  `/api/admin/campaigns...`, economics in settings.
- Bot: channel verification checks, campaign post helper, sponsor notifications.

## UI sketch
- Mini App: Sponsor hub tab/entry ("For channels"), apply flow, campaign request form
  with live quote, sponsor dashboard (campaigns, sales, earnings), share/post kit.
  Feed/detail sponsored treatment. EN/FA, RTL, animations always on, sliders/toman rules.
- Admin: Sponsors + Campaigns queues in More/nav, escrow review, economics settings.
  Bottom tab bar pattern preserved.

## Phases / checklist
- [x] P0 Design freeze (economics decided 27 Dec 2026): economics defaults (share %, fees, caps), items-vs-campaigns
      table decision, verification method, auto-approve policy. (Joe decisions below)
- [ ] P1 Backend: sponsors + verification, campaign request/review, escrow ledger,
      sponsor share at draw, self-buy block, admin queues/settings, migration, tests.
- [ ] P2 Mini App: sponsor hub, apply, request form + quote, dashboard, feed/detail
      sponsored UI, share kit.
- [ ] P3 Admin UI: sponsor/campaign queues, escrow review, economics settings.
- [ ] P4 Bot: verification checks, channel post helper, notifications.
- [ ] P5 Hardening: rate limits/caps, abuse cases, integration tests (CI Postgres),
      staging smoke: apply -> approve -> escrow -> live -> draw -> winner+share paid;
      refund path escrow returned.
- [ ] Later: subscriber giveaways (join-gated), sponsor tiers/badges, campaign
      analytics export, auto-approve trusted sponsors, multi-channel per sponsor.

## Campaign scenarios (prepared 27 Dec 2026, from code read)

Existing machinery: item statuses open/drawing/sold_out/completed/rerolled/refunded;
decideDrawOutcome: sold_out=complete draw, deadline drawing >=threshold=reroll draw,
<threshold=refund; zero tickets=refund. Pause halts sales/alerts, never extends deadline.
Admin end-now claims drawing + outbox execute_draw (draw or refund by threshold).

| # | Scenario | Handling |
|---|----------|----------|
| 1 | Sponsor applies, channel invalid/not admin/bot not added | Pending + verification code; manual review rejects with note; no campaign until verified |
| 2 | Sponsor approved, campaign rejected | Note to sponsor, can edit+resubmit as new request; caps count approved/live only |
| 3 | Approved, escrow never paid | awaiting_escrow expires after 72h -> cancelled, slot freed, no money moved |
| 4 | Escrow receipt fake/wrong amount/duplicate | Admin rejects receipt, campaign stays awaiting_escrow; duplicate reference blocked like top-ups |
| 5 | Escrow paid from wallet, insufficient | Blocked at hold; sponsor tops up first; no partial escrow |
| 6 | Sponsor cancels before live | Allowed pre-escrow free; post-escrow pre-live: escrow released full, campaign cancelled |
| 7 | Live, sells out early | sold_out -> immediate draw (existing), settlement sellout math |
| 8 | Live, deadline >=threshold, not sold out | Reroll draw; revenue >=prize so sponsor fully reimbursed + 50% surplus |
| 9 | Live, deadline <threshold | Buyers refunded full, escrow released full to sponsor, no share, $0 fee |
| 10 | Live, zero tickets | Refund path no-op buyers, escrow released full |
| 11 | Sponsor wants cancel/edit live | Not allowed unilaterally; request to admin; admin end-now = draw-or-refund by threshold (escrow protects winner/buyers) |
| 12 | Admin pause (fraud report etc) | Sales halt, deadline unchanged; resume or end-now; sponsor+buyers notified |
| 13 | Sponsor banned mid-campaign | Live campaign continues to draw/refund (buyers/winner protected by escrow); sponsor share/reimbursement held pending admin decision; no new campaigns |
| 14 | Sponsor self-buy / alt accounts | Self-buy blocked; alt detection = manual review signal, admin can void+refund campaign pre-draw |
| 15 | Winner is sponsor-affiliated | Same as 14; if proven pre-payout admin voids draw -> refund all + escrow held for review |
| 16 | Channel deleted/renamed/bot removed mid-campaign | Campaign continues (escrow locked); sponsor badge shows last verified identity; re-verify before next campaign |
| 17 | Backend asleep at deadline | Draw late on wake (reconciler), sales already closed at deadline; disclosed; external ping is ops fix |
| 18 | Draw job fails/stranded | Outbox claim/lease/retry/DLQ + stranded re-enqueue cap (existing); settlement exactly-once guard |
| 19 | Settlement replay/double-run | Settlement status + ledger idempotency keys; second run no-op |
| 20 | Sponsor share/reimbursement rounding | Floor cent sponsor, platform remainder; revenue/prize exact cents at $1 tickets |
| 21 | Toman/Stars-funded escrow or tickets | Existing locked-rate rails; escrow accounted USD only |
| 22 | Sponsor withdraws earnings | Existing manual withdrawal, minimums apply; escrow never withdrawable |
| 23 | Campaign image/link malicious | Manual review gate; image URL validated; admin can pause/end |
| 24 | Legal complaint / takedown | Admin pause -> end-now refund path; escrow disposition admin decision audited |
| 25 | Multiple campaigns same sponsor overlapping | Allowed within caps; each escrow separate; settlement per campaign |
| 26 | Prize value edits after approval | Locked at approval; change = reject + new request |

## Invariants (never regress)
- Single USD ledger; toman locked at submission; deposit min $1/10,000 toman,
  withdrawal min $10/1,000,000 toman; sliders not buttons; user-facing name = toman.
- Manual flows: receipts/KYC/withdrawals manual; no real crypto gateway yet.
- Money: row locks user-then-item, idempotency, exactly-once credits, balance never
  cached, never-cache list from best-practices programme, rate locked in money txs.
- Queue: outbox claim/lease/dedupe/priority lanes; Telegram classification/pacing.
- Deployment: backend API + ONE static service (app `/`, admin `/admin`); manual
  Render deploy trigger after merge; backend build `npm ci && npm run build`,
  NODE_VERSION=24; compiled `node dist/server.js`.
- Animations always on (ignore reduce-motion). Branches only, PRs, CI green incl.
  backend-integration before merge.

## Open decisions (Joe)
- [ ] Broadcast announcements: marketing opt-in only (current) or ping everyone
- [ ] Admin Settings still needed before real money: toman rate, payment
      instructions, support/terms URLs
- [ ] Legal/licensing review per launch market; bot token rotation (passed via chat)
- [ ] Free-tier limits: backend sleep (deadline draws late), free Postgres 30-day expiry
