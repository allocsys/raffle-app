-- Raffle Hub P5 hardening. Additive + idempotent.
-- 1. Token-free avatar: store only the Telegram photo file_id; bytes are
--    proxied server-side, the bot token never reaches clients.
alter table sponsors add column if not exists avatar_file_id text;
-- 2. Sponsor badge aggregates (campaignsRun/prizesPaidUsd scalar subqueries
--    per feed row) + public sponsor campaign list.
create index if not exists campaigns_sponsor_status_idx
  on campaigns (sponsor_id, status, created_at desc);
-- 3. Admin campaign/escrow queues filter by (status, escrow_status).
create index if not exists campaigns_status_escrow_created_idx
  on campaigns (status, escrow_status, created_at);
-- 4. Feed ?sponsored=1 filter: live sponsored items by deadline.
create index if not exists items_sponsored_feed_idx
  on items (ends_at, id)
  where sponsor_id is not null and status = 'open';
