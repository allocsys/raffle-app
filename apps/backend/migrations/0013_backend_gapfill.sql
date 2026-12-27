-- Backend gap-fill: notification read-state, admin payment/support config,
-- responsible-play daily limits, watchlist ending-soon/almost-full alert dedupe.
-- Additive + idempotent: every statement is safe to re-run at boot. Money invariants
-- from 0009-0012 (ledger uniqueness, idempotency, locked rates, commit-reveal) untouched.
-- No demo payment addresses anywhere: payment_instructions defaults to '{}' and the
-- support/terms fields default to null until an admin sets real values.

-- 1. Notification read-state (server-side, per user). Existing rows are unread.
alter table notifications add column if not exists read_at timestamptz;
create index if not exists notifications_unread_idx
  on notifications (user_id, created_at desc) where read_at is null;

-- 2. Admin-configured manual payment instructions + support/terms links.
--    payment_instructions is a JSON object keyed by canonical manual method
--    (bank_transfer, crypto, crypto_usdt, crypto_bnb, irr, other); values are
--    admin-written instruction text shown to users before they submit a receipt.
alter table platform_settings
  add column if not exists payment_instructions jsonb not null default '{}'::jsonb,
  add column if not exists support_url text,
  add column if not exists support_username text,
  add column if not exists terms_url text;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'platform_settings_payment_instructions_object_check') then
    alter table platform_settings add constraint platform_settings_payment_instructions_object_check
      check (jsonb_typeof(payment_instructions) = 'object');
  end if;
  if not exists (select 1 from pg_constraint where conname = 'platform_settings_support_fields_len_check') then
    alter table platform_settings add constraint platform_settings_support_fields_len_check
      check (
        (support_url is null or char_length(support_url) <= 2048)
        and (terms_url is null or char_length(terms_url) <= 2048)
        and (support_username is null or char_length(support_username) <= 64)
      );
  end if;
end $$;

-- 3. Responsible-play limits: per-user, user-settable, null = no limit.
--    Enforced at top-up submission (pending+confirmed count) and ticket purchase
--    (purchases net of refunds), per UTC day. See src/lib/limits.ts.
alter table users
  add column if not exists daily_deposit_limit_usd numeric(12, 2),
  add column if not exists daily_ticket_spend_limit_usd numeric(12, 2);
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'users_daily_limits_positive_check') then
    alter table users add constraint users_daily_limits_positive_check
      check (
        (daily_deposit_limit_usd is null or daily_deposit_limit_usd > 0)
        and (daily_ticket_spend_limit_usd is null or daily_ticket_spend_limit_usd > 0)
      );
  end if;
end $$;
-- Daily-usage lookups for limit enforcement.
create index if not exists wallet_topup_user_created_idx
  on wallet_topup_requests (user_id, created_at desc);

-- 4. Watchlist alerts dedupe: each alert kind fires at most once per user+item, ever.
--    The primary key is the dedupe; the reconciler inserts here first and only
--    enqueues a notification when the insert actually claimed the slot.
create table if not exists watchlist_alerts (
  user_id bigint not null references users(telegram_id),
  item_id uuid not null references items(id) on delete cascade,
  kind text not null check (kind in ('ending_soon', 'almost_full')),
  created_at timestamptz not null default now(),
  primary key (user_id, item_id, kind)
);
create index if not exists watchlist_alerts_item_idx on watchlist_alerts (item_id, kind);
