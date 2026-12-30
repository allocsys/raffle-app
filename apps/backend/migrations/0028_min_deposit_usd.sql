-- Admin-tunable minimum deposits. USD covers crypto and Stars; toman covers bank and gateway.
alter table platform_settings
  add column if not exists min_deposit_usd numeric(12,2) not null default 1
    check (min_deposit_usd >= 0.1 and min_deposit_usd <= 1000),
  add column if not exists min_deposit_toman integer not null default 100000
    check (min_deposit_toman >= 10000 and min_deposit_toman <= 100000000);
