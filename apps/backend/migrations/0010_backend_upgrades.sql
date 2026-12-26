-- Backend upgrades (discovery, my activity, engagement, admin depth, hardening).
-- Additive only; every statement is idempotent so a re-run at boot is a no-op.
-- Money invariants from 0009 (ledger uniqueness, idempotency, commit-reveal) untouched.

-- 1. Discovery metadata + featured/pinned + scheduled start + popularity counter.
alter table items add column if not exists category text;
alter table items add column if not exists tags text[] not null default '{}';
alter table items add column if not exists is_featured boolean not null default false;
alter table items add column if not exists featured_at timestamptz;
alter table items add column if not exists starts_at timestamptz;
alter table items add column if not exists view_count bigint not null default 0;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'items_category_len_check') then
    alter table items add constraint items_category_len_check
      check (category is null or (char_length(category) between 1 and 64));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'items_tags_cardinality_check') then
    alter table items add constraint items_tags_cardinality_check
      check (cardinality(tags) <= 10);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'items_starts_before_ends_check') then
    alter table items add constraint items_starts_before_ends_check
      check (starts_at is null or starts_at < ends_at);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'items_view_count_check') then
    alter table items add constraint items_view_count_check check (view_count >= 0);
  end if;
end $$;

-- Feed/discovery indexes (live = open, unpaused; starts_at/ends_at filtered at query time).
create index if not exists items_feed_idx
  on items (is_featured desc, ends_at asc, id) where status = 'open' and is_paused = false;
create index if not exists items_newest_idx
  on items (is_featured desc, created_at desc, id) where status = 'open' and is_paused = false;
create index if not exists items_popular_idx
  on items (is_featured desc, tickets_sold desc, view_count desc, id)
  where status = 'open' and is_paused = false;
create index if not exists items_price_idx
  on items (is_featured desc, ticket_price_usd asc, id) where status = 'open' and is_paused = false;
create index if not exists items_category_idx
  on items (category) where status = 'open' and is_paused = false;
create index if not exists items_tags_gin_idx on items using gin (tags);

-- 2. Item views: one counted view per user per item per UTC day (dedupe = no write
--    amplification from refresh spam; items.view_count only increments on a new row).
create table if not exists item_views (
  item_id uuid not null references items(id) on delete cascade,
  user_id bigint not null references users(telegram_id),
  viewed_on date not null default (now() at time zone 'utc')::date,
  created_at timestamptz not null default now(),
  primary key (item_id, user_id, viewed_on)
);
create index if not exists item_views_user_idx on item_views (user_id, created_at desc);

-- 3. Notification preferences: honoured by the notifier (Telegram delivery).
--    In-app notification records are still written (status 'skipped' when muted).
create table if not exists notification_preferences (
  user_id bigint primary key references users(telegram_id),
  draw_results boolean not null default true,
  wallet_activity boolean not null default true,
  marketing boolean not null default false,
  updated_at timestamptz not null default now()
);

alter table notifications drop constraint if exists notifications_status_check;
alter table notifications add constraint notifications_status_check
  check (status in ('pending', 'sent', 'failed', 'skipped'));

-- 4. Activity / leaderboard / winners / admin-lookup indexes.
create index if not exists tickets_user_created_idx on tickets (user_id, created_at desc, item_id);
create index if not exists wallet_tx_user_created_idx
  on wallet_transactions (user_id, created_at desc, id);
create index if not exists wallet_tx_user_type_created_idx
  on wallet_transactions (user_id, type, created_at desc, id);
create index if not exists draws_completed_idx
  on draws (completed_at desc, id) where status = 'completed';
create index if not exists referrals_referrer_created_idx
  on referrals (referrer_id, created_at desc);
create index if not exists users_username_lower_idx on users (lower(username));
create index if not exists users_created_idx on users (created_at desc);
create index if not exists items_created_idx on items (created_at desc);
