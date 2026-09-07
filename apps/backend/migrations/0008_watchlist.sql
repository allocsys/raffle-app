-- Backs real backend persistence for the Mini App's watchlist (plan.md Mini App Frontend
-- Status: watchlisting was previously "client-side-only (no backend table -- resets on
-- reload)"). See apps/backend/src/api/routes/watchlist.ts for the GET/POST/DELETE endpoints
-- this table serves, and apps/miniapp/src/App.tsx's watchlistedIds state / toggleWatchlist
-- function for how the frontend now persists toggles instead of only holding them in memory.
--
-- A user can only watchlist a given item once, so (user_id, item_id) is the primary key --
-- no separate uuid id column is needed (mirrors the compound-key style of the `referrals`
-- table in 0001_init.sql, which uses referred_id as its primary key rather than a synthetic
-- one). POST is `on conflict (user_id, item_id) do nothing` and DELETE is a plain match-and-
-- remove, so both are idempotent -- toggling never errors just because the current state
-- already matches what's being requested.
create table watchlist_items (
  user_id     bigint not null references users(telegram_id),
  item_id     uuid not null references items(id),
  created_at  timestamptz not null default now(),
  primary key (user_id, item_id)
);

-- Supports "get my watchlist" (GET /api/watchlist, filtered by user_id) -- the only read
-- direction this table serves today.
create index watchlist_items_user_id_idx on watchlist_items(user_id);
