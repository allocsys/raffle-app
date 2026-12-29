-- E5 referral tiers + E6 bundles/lucky numbers. Verify number vs main (last known 0021).
alter table platform_settings
  add column if not exists referral_tier_bronze_min int not null default 1,
  add column if not exists referral_tier_silver_min int not null default 5,
  add column if not exists referral_tier_gold_min int not null default 20,
  add column if not exists referral_tier_bronze_bps int not null default 200,
  add column if not exists referral_tier_silver_bps int not null default 300,
  add column if not exists referral_tier_gold_bps int not null default 500,
  add column if not exists bundle5_discount_bps int not null default 0,
  add column if not exists bundle10_discount_bps int not null default 0;
-- Lucky numbers: uniqueness per item in DB (race loser handled in buy tx).
create unique index if not exists tickets_item_number_unique on tickets (item_id, ticket_number);
-- Exactly-once tier credit/clawback ride wallet idempotency keys
-- (ref-tier:<purchaseTxId> / ref-tier-clawback:<purchaseTxId>); ensure the guard exists.
create unique index if not exists wallet_tx_user_idempotency_unique
  on wallet_transactions (user_id, idempotency_key) where idempotency_key is not null;
-- New wallet tx types for E5.
alter table wallet_transactions drop constraint if exists wallet_transactions_type_check;
alter table wallet_transactions add constraint wallet_transactions_type_check check (type in (
  'topup_crypto', 'topup_stars', 'topup_irr', 'topup_manual',
  'ticket_purchase', 'refund', 'payout',
  'referral_bonus', 'first_charge_bonus', 'referral_tier_bonus', 'referral_tier_clawback',
  'withdrawal_hold', 'withdrawal_refund', 'admin_adjustment',
  'escrow_hold', 'escrow_release', 'escrow_payout', 'sponsor_share', 'listing_fee'
));
