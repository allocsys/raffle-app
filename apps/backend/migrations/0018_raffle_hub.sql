-- Raffle Hub: verified channel sponsors run their own campaigns (prize escrowed
-- up front, item listed on approval, revenue settled after the draw).
-- Additive + idempotent: every statement is safe to re-run at boot.
-- Money invariants from 0009-0017 (ledger uniqueness, idempotency, row locks,
-- commit-reveal) are preserved; the ledger type list and the reference
-- uniqueness index are extended, never narrowed.

-- 1. Sponsor economics + limits, admin-configurable on the singleton settings
--    row. margin_pct/share_bps are snapshotted onto each campaign at approval
--    so a later settings change never moves the economics of a live campaign.
--    sponsor_new_* caps apply until first_successful_draw_at is set.
alter table platform_settings
  add column if not exists sponsor_margin_pct numeric(5, 4) not null default 0.30
    check (sponsor_margin_pct >= 0),
  add column if not exists sponsor_share_bps integer not null default 5000
    check (sponsor_share_bps between 0 and 10000),
  add column if not exists sponsor_min_prize_usd numeric(12, 2) not null default 10
    check (sponsor_min_prize_usd > 0),
  add column if not exists sponsor_max_prize_usd numeric(12, 2) not null default 1000
    check (sponsor_max_prize_usd > 0),
  add column if not exists sponsor_new_max_prize_usd numeric(12, 2) not null default 200
    check (sponsor_new_max_prize_usd > 0),
  add column if not exists sponsor_new_weekly_cap integer not null default 2
    check (sponsor_new_weekly_cap >= 0),
  add column if not exists sponsor_weekly_cap integer not null default 5
    check (sponsor_weekly_cap >= 0),
  add column if not exists sponsor_min_duration_days integer not null default 1
    check (sponsor_min_duration_days > 0),
  add column if not exists sponsor_max_duration_days integer not null default 14
    check (sponsor_max_duration_days > 0),
  add column if not exists sponsor_escrow_expiry_hours integer not null default 72
    check (sponsor_escrow_expiry_hours > 0),
  add column if not exists sponsor_listing_fee_usd numeric(12, 2) not null default 0
    check (sponsor_listing_fee_usd >= 0);

-- 2. Sponsors: one row per user who applied with a Telegram channel.
--    Verification is manual (admin review), bot_admin (the platform bot is an
--    admin of the channel), or code (a one-time code posted in the channel).
--    reverify_required is set when a verified channel changes hands/username
--    and must be re-proven before new campaigns. A banned sponsor keeps its
--    channel claim (see the partial unique index) so the channel cannot be
--    re-registered under a fresh account to dodge the ban.
create table if not exists sponsors (
  id uuid primary key default gen_random_uuid(),
  user_id bigint not null unique references users(telegram_id),
  channel_id bigint,
  channel_username text not null,
  channel_title text,
  avatar_url text,
  subscriber_count bigint,
  status text not null default 'pending'
    check (status in ('pending', 'verified', 'rejected', 'banned')),
  verify_method text check (verify_method in ('manual', 'bot_admin', 'code')),
  verification_code text,
  verification_code_expires_at timestamptz,
  bot_verified_at timestamptz,
  verified_at timestamptz,
  reverify_required boolean not null default false,
  first_successful_draw_at timestamptz,
  reviewed_by uuid references admins(id),
  reviewed_at timestamptz,
  review_note text,
  banned_at timestamptz,
  ban_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- One live claim per channel (case-insensitive: Telegram usernames are).
-- Rejected rows fall out, so a rejected applicant's channel can be claimed
-- again; pending/verified/banned rows hold the claim.
create unique index if not exists sponsors_channel_username_uidx
  on sponsors (lower(channel_username))
  where status in ('pending', 'verified', 'banned');
create index if not exists sponsors_status_created_idx
  on sponsors (status, created_at);

-- 3. Campaigns: a sponsor's proposed raffle. Lifecycle: pending_review ->
--    awaiting_escrow (approved, economics snapshotted) -> live (escrow locked,
--    item created) -> settled / refunded / voided; rejected/cancelled/expired
--    are pre-live exits. Escrow is either a wallet hold (escrow_hold ledger
--    row) or a manual receipt an admin reviews; escrow_status tracks it
--    independently of the campaign status. Settlement splits revenue into
--    prize reimbursement, sponsor share and platform share; the sponsor share
--    can be held (settlement_status = 'held') pending admin release.
create table if not exists campaigns (
  id uuid primary key default gen_random_uuid(),
  sponsor_id uuid not null references sponsors(id),
  item_id uuid unique references items(id),
  title text not null,
  description text not null default '',
  image_url text,
  prize_value_usd numeric(12, 2) not null check (prize_value_usd > 0),
  duration_days integer not null check (duration_days > 0),
  requested_starts_at timestamptz,
  category text,
  tags text[] not null default '{}',
  status text not null default 'pending_review'
    check (status in (
      'pending_review', 'awaiting_escrow', 'rejected', 'cancelled', 'expired',
      'live', 'settled', 'refunded', 'voided'
    )),
  -- Economics snapshot taken at approval (null until then).
  margin_pct numeric(5, 4),
  share_bps integer check (share_bps is null or share_bps between 0 and 10000),
  ticket_price_usd numeric(12, 2),
  ticket_count integer,
  reroll_threshold integer,
  listing_fee_usd numeric(12, 2) not null default 0 check (listing_fee_usd >= 0),
  -- Escrow.
  escrow_status text not null default 'none'
    check (escrow_status in (
      'none', 'awaiting', 'pending_review', 'locked',
      'released', 'paid_out', 'held', 'expired'
    )),
  escrow_amount_usd numeric(12, 2),
  escrow_method text check (escrow_method in ('wallet', 'manual')),
  escrow_receipt_reference text,
  escrow_receipt_url text,
  escrow_submitted_at timestamptz,
  escrow_reviewed_by uuid references admins(id),
  escrow_reviewed_at timestamptz,
  escrow_review_note text,
  escrow_locked_at timestamptz,
  escrow_expires_at timestamptz,
  -- Review / lifecycle trail.
  reviewed_by uuid references admins(id),
  reviewed_at timestamptz,
  review_note text,
  approved_at timestamptz,
  end_requested_at timestamptz,
  cancelled_at timestamptz,
  -- Settlement (null until the draw resolves).
  settlement_status text not null default 'none'
    check (settlement_status in ('none', 'settled', 'held', 'released')),
  revenue_usd numeric(12, 2),
  reimbursement_usd numeric(12, 2),
  sponsor_share_usd numeric(12, 2),
  platform_share_usd numeric(12, 2),
  winner_user_id bigint references users(telegram_id),
  settled_at timestamptz,
  share_held_reason text,
  share_released_at timestamptz,
  share_released_by uuid references admins(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- The same manual escrow receipt cannot back two campaigns while either is
-- in flight or has been honoured (mirrors wallet_topup_receipt_uidx, 0009).
create unique index if not exists campaigns_escrow_receipt_uidx
  on campaigns (escrow_receipt_reference)
  where escrow_receipt_reference is not null
    and escrow_status in ('pending_review', 'locked', 'paid_out', 'released', 'held');
create index if not exists campaigns_sponsor_created_idx
  on campaigns (sponsor_id, created_at desc);
create index if not exists campaigns_status_created_idx
  on campaigns (status, created_at);
-- Escrow expiry sweep: approved campaigns whose escrow window has lapsed.
create index if not exists campaigns_escrow_expires_idx
  on campaigns (escrow_expires_at)
  where status = 'awaiting_escrow';

-- 4. Items link back to their sponsor/campaign (both null for platform items).
--    One item per campaign, enforced here as well as by campaigns.item_id.
alter table items add column if not exists sponsor_id uuid references sponsors(id);
alter table items add column if not exists campaign_id uuid references campaigns(id);
create unique index if not exists items_campaign_uidx
  on items (campaign_id) where campaign_id is not null;
create index if not exists items_sponsor_idx
  on items (sponsor_id) where sponsor_id is not null;

-- 5. Ledger: sponsor money movements are first-class ledger rows.
--    escrow_hold (debit at lock), escrow_release (credit back on
--    cancel/expire/refund), escrow_payout (prize paid to the winner),
--    sponsor_share (revenue share credit at settlement), listing_fee (debit
--    at approval). Full list = 0014's list plus the five new types.
alter table wallet_transactions drop constraint if exists wallet_transactions_type_check;
alter table wallet_transactions add constraint wallet_transactions_type_check check (type in (
  'topup_crypto', 'topup_stars', 'topup_irr', 'topup_manual',
  'ticket_purchase', 'refund', 'payout',
  'referral_bonus', 'first_charge_bonus',
  'withdrawal_hold', 'withdrawal_refund',
  'admin_adjustment',
  'escrow_hold', 'escrow_release', 'escrow_payout',
  'sponsor_share', 'listing_fee'
));
-- Reference uniqueness extended to the new types (reference_id = campaign id):
-- each escrow/share/fee movement happens at most once per user+campaign.
-- Existing list preserved exactly as created in 0009 (0014/0016/0017 did not
-- alter this index; admin_adjustment stays excluded, as in 0014).
drop index if exists wallet_tx_reference_uidx;
create unique index wallet_tx_reference_uidx
  on wallet_transactions (user_id, type, reference_id)
  where reference_id is not null and type in (
    'topup_crypto', 'topup_stars', 'topup_irr', 'topup_manual',
    'refund', 'payout', 'referral_bonus', 'first_charge_bonus',
    'withdrawal_hold', 'withdrawal_refund',
    'escrow_hold', 'escrow_release', 'escrow_payout',
    'sponsor_share', 'listing_fee'
  );
