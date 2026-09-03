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
2. [ ] **Item detail** — full photos/description, ticket purchase flow, odds transparency, watchlist toggle
3. [ ] **Draw / winner animation** — the live draw moment (spinning/reveal), winner announcement
4. [ ] **Wallet / top-up** — balance, crypto + IRR top-up flows, transaction history
5. [ ] **Referral screen** — referral link, tiered reward status, referred users' activity
6. [ ] **Winner wall** — past winners feed, social proof
7. [ ] **Bot `/start` message** — intro + Terms & Conditions + "I Agree" + launch Mini App button

## Status
Screen 1 (Marketplace feed) approved. Moving to screen 2 (Item detail).

## Approved Patterns (from Marketplace feed, screen 1)
- Card layout: photo placeholder on top, info block below, 12px radius, hairline border
- Info hierarchy per item: title + time-left on top row, price/ticket + odds as one secondary line,
  progress bar (tickets sold) directly below, tickets-sold count + watchlist heart on bottom row
- Progress bars: 6px height, accent fill, track in --surface-1
- Bottom tab bar: Feed / Watchlist / Wallet / Profile, icon + 11px label, active = text-primary,
  inactive = text-muted
- Icons: Tabler outline set throughout
- Keep this pattern (card structure, info hierarchy, tab bar) consistent across all screens

## Process
- Design one screen at a time in-conversation (via visual mockup)
- Iterate until approved
- Once approved, note key decisions here (layout, colors, key interaction patterns) so later
  screens stay consistent
- Move to next screen
