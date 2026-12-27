-- Opt-in automatic USD (USDT) -> toman rate. usd_rate_synced_at is the last
-- time a source confirmed the stored rate.
alter table platform_settings
  add column if not exists usd_rate_auto boolean not null default false,
  add column if not exists usd_rate_synced_at timestamptz;
