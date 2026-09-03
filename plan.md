# Raffle App — Product Plan

Mobile-friendly app where users list items with photos/descriptions, and others buy chance-based
tickets (priced at ~1% of item value each). A random ticket wins the item.

## Core Pitch
- List an item: photos + description
- Buy tickets: ~1% of item value per ticket, multiple tickets = better odds
- Random draw: one ticket number wins the item
- Referral system with bonuses
- First-charge bonus (reward for a user's first payment)
- Animated, mobile-first frontend

## Additional Features

### Trust & Fairness
- Live draw animation (spinning wheel / number reveal) for a visible, verifiable draw moment
- Odds transparency: show total tickets sold and win probability per ticket clearly on each listing
- Winner wall / past winners feed to build credibility for new users
- Auto-refund or reroll if an item doesn't sell enough tickets by its deadline

### Growth & Retention
- Tiered referral system: unique referral links, rewards that scale with referred activity (not flat)
- First-charge bonus: extra credit/tickets on a user's first payment
- Instagram post/story engagement bonus: user posts/shares a story (e.g. tagging the app or a
  listing) and submits proof (screenshot or story link) to claim a free ticket — which item(s) the
  free ticket applies to still TBD
  - Needs a verification method (manual review, screenshot upload, or Instagram API story-mention
    check) and fraud/abuse prevention (rate limits, one claim per post, duplicate-image detection)
- Push notifications: ticket sold, draw starting soon, draw results, "you won"
- Social share cards: auto-generated image when someone buys a ticket or wins, for sharing

### Core UX
- Live countdown + progress bar per item (tickets sold vs. total available) to drive urgency
- Save/watchlist for items a user is interested in
- Wallet/credits system to hold bonuses, refunds, and referral payouts

### Payments — Wallet Top-Up
- Crypto top-up: accept major coins/stablecoins (e.g. USDT) via a crypto payment processor or
  direct wallet address + on-chain confirmation
- Iranian Rial (IRR) top-up: integrate a local Iranian payment gateway (e.g. ZarinPal, IDPay,
  ZibPay) since major international processors (Stripe, PayPal, etc.) generally don't support Iran
- Wallet stores balance in a normalized unit (credits) with clear conversion rates shown for both
  crypto and IRR deposits
- Transaction history and receipts per top-up method for support/dispute handling

### Compliance (flag before launch)
- KYC + age verification — likely required given chance-to-win-for-payment mechanics
- Reward-based raffles are regulated as gambling/lottery in many jurisdictions; confirm
  licensing requirements per target market before launch
- Iran-related payments carry sanctions exposure: US/EU sanctions restrict many international
  processors, crypto exchanges, and hosting/infra providers from serving Iranian users or IRR
  transactions — get legal counsel on sanctions and AML exposure before integrating IRR or
  crypto rails tied to Iran
- Crypto payments add AML/KYC and volatility considerations (price swings between deposit and
  ticket purchase, on-chain transaction monitoring)

## Open Questions / Next Steps
- [ ] Target platform: native iOS/Android vs. mobile web/PWA
- [ ] Payment processor and payout/escrow model for item value + fees
- [ ] Legal review of raffle/lottery regulations per launch market
- [ ] Draw randomness: verifiable/provably-fair mechanism (e.g. commit-reveal, on-chain VRF, or
      trusted third-party RNG)
- [ ] Referral reward structure and abuse prevention (fraud detection for fake referrals)
