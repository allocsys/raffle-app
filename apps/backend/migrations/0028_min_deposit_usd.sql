-- Admin-tunable minimum deposit (USD). Toman and Stars minimums derive from it.
alter table platform_settings
  add column if not exists min_deposit_usd numeric(12,2) not null default 1
    check (min_deposit_usd >= 0.1 and min_deposit_usd <= 1000);
