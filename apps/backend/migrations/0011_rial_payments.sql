-- Rial (IRR) manual top-ups + withdrawals with rate locked at submission/request.
-- Single USD balance/ledger: rial is converted once at the locked admin rate
-- (platform_settings.usd_to_toman_rate, toman per USD; 1 toman = 10 rial).
-- Top-up USD credit is floored to the cent; withdrawal USD hold is ceiled to the cent.
--
-- NUMBERING FLAG for waley integrating parallel work: this base (main@3a3afb7) ends at
-- 0010_backend_upgrades.sql and has NO read_at migration. If a 0011_* read_at migration
-- from parallel work lands first, renumber this file to the next free number before
-- applying; nothing here depends on read_at.
--
-- Additive + idempotent: safe to re-run, existing rows default to USD with null rial
-- fields, constraints only bind IRR rows (and rial bounds whenever amount_rial is set).

-- Top-up requests: currency + rial amount + locked rate. quoted_amount_usd (0009,
-- numeric(12,2)) is reused for the locked USD quote; requested_amount stays null for
-- rial rows because numeric(12,2) cannot hold up to 10^12 rial -- amount_rial is
-- authoritative.
alter table wallet_topup_requests
  add column if not exists currency text not null default 'USD',
  add column if not exists amount_rial bigint,
  add column if not exists locked_rate_toman_per_usd numeric(12, 2);

alter table wallet_topup_requests
  drop constraint if exists wallet_topup_requests_currency_check;
alter table wallet_topup_requests
  add constraint wallet_topup_requests_currency_check check (currency in ('USD', 'IRR'));
alter table wallet_topup_requests
  drop constraint if exists wallet_topup_requests_rial_fields_check;
alter table wallet_topup_requests
  add constraint wallet_topup_requests_rial_fields_check check (
    (currency = 'IRR' and amount_rial is not null
      and locked_rate_toman_per_usd is not null and locked_rate_toman_per_usd > 0
      and quoted_amount_usd is not null)
    or (currency = 'USD' and amount_rial is null and locked_rate_toman_per_usd is null)
  );
alter table wallet_topup_requests
  drop constraint if exists wallet_topup_requests_amount_rial_bounds_check;
alter table wallet_topup_requests
  add constraint wallet_topup_requests_amount_rial_bounds_check check (
    amount_rial is null or (amount_rial >= 10000 and amount_rial <= 1000000000000)
  );
create index if not exists wallet_topup_irr_pending_idx
  on wallet_topup_requests (status, created_at)
  where currency = 'IRR' and status = 'pending';

-- Withdrawal requests: currency + rial amount + locked rate + exact USD hold.
-- amount_usd remains the held/debited USD amount (existing hold semantics);
-- usd_held mirrors it for rial rows so the hold is explicit in API responses.
alter table withdrawal_requests
  add column if not exists currency text not null default 'USD',
  add column if not exists amount_rial bigint,
  add column if not exists locked_rate_toman_per_usd numeric(12, 2),
  add column if not exists usd_held numeric(12, 2);

alter table withdrawal_requests
  drop constraint if exists withdrawal_requests_currency_check;
alter table withdrawal_requests
  add constraint withdrawal_requests_currency_check check (currency in ('USD', 'IRR'));
alter table withdrawal_requests
  drop constraint if exists withdrawal_requests_rial_fields_check;
alter table withdrawal_requests
  add constraint withdrawal_requests_rial_fields_check check (
    (currency = 'IRR' and amount_rial is not null
      and locked_rate_toman_per_usd is not null and locked_rate_toman_per_usd > 0
      and usd_held is not null and usd_held = amount_usd)
    or (currency = 'USD' and amount_rial is null and locked_rate_toman_per_usd is null)
  );
alter table withdrawal_requests
  drop constraint if exists withdrawal_requests_amount_rial_bounds_check;
alter table withdrawal_requests
  add constraint withdrawal_requests_amount_rial_bounds_check check (
    amount_rial is null or (amount_rial >= 10000 and amount_rial <= 1000000000000)
  );
create index if not exists withdrawal_irr_pending_idx
  on withdrawal_requests (status, created_at)
  where currency = 'IRR' and status = 'pending';
