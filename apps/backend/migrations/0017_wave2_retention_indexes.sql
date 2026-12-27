-- Wave-2 item 29: drop redundant prefix indexes + retention support.
-- Idempotent (drop/create if [not] exists). NO unique/constraint index is
-- touched. Evidence is structural: each dropped index's key is an exact
-- prefix of a wider index (or the PK) on the same table whose predicate
-- is a superset, so every query the narrow index could serve is served
-- by the wider one; the narrow copy only costs write amplification.
-- (No production pg_stat_user_indexes access from here; because the
-- redundancy is structural, idx_scan counts cannot make a prefix index
-- necessary -- at most they show the planner preferring the smaller copy.)

-- tickets(item_id) < tickets_item_user_idx(item_id,user_id), and also a
-- prefix of the unique(item_id,ticket_number) constraint index.
drop index if exists tickets_item_id_idx;
-- tickets(user_id) < tickets_user_created_idx(user_id,created_at desc,item_id).
drop index if exists tickets_user_id_idx;
-- wallet_transactions(user_id) < wallet_tx_user_balance_cover_idx
-- (user_id,created_at desc,id) include(amount_usd,type).
drop index if exists wallet_transactions_user_id_idx;
-- wallet_tx_user_created_idx(user_id,created_at desc,id) is the exact key
-- of wallet_tx_user_balance_cover_idx, which adds INCLUDE columns
-- (flagged for item 29 in migration 0015).
drop index if exists wallet_tx_user_created_idx;
-- referrals(referrer_id) < referrals_referrer_cover_idx(referrer_id,
-- referred_id) include(bonus_awarded_at). referrals_referrer_created_idx
-- is KEPT: its second column (created_at) differs.
drop index if exists referrals_referrer_id_idx;
-- wallet_topup_requests(user_id) < wallet_topup_user_created_idx
-- (user_id,created_at desc).
drop index if exists wallet_topup_requests_user_id_idx;
-- watchlist_items(user_id) < PK(user_id,item_id) and <
-- watchlist_items_user_created_idx(user_id,created_at desc,item_id desc).
drop index if exists watchlist_items_user_id_idx;
-- admin_audit_log(created_at desc) < admin_audit_log_created_id_idx
-- (created_at desc,id desc).
drop index if exists admin_audit_log_created_idx;
-- Pending-queue partials < the any-status admin history indexes from
-- 0015: (status,created_at) where status='pending' is served by
-- (status,created_at,id) with the status='pending' predicate.
drop index if exists wallet_topup_pending_idx;
drop index if exists withdrawal_pending_idx;
drop index if exists kyc_pending_idx;
-- 0010 feed indexes lead with is_featured desc, but the feed sorts by the
-- expression (case when is_featured then 0 else 1 end); 0015 added the
-- matching items_feed_rank_* indexes and flagged these four as superseded
-- for item 29. items_category_idx is KEPT (no wider equivalent).
drop index if exists items_feed_idx;
drop index if exists items_newest_idx;
drop index if exists items_popular_idx;
drop index if exists items_price_idx;

-- KEPT deliberately (not redundant): notifications_unread_idx (partial
-- read_at is null selectivity), draws_completed_idx (NULLS ordering
-- differs from draws_winners_idx), outbox_pending_idx (available_at-first
-- is not a prefix of the priority-first claim index),
-- wallet_tx_user_type_created_idx, referrals_referrer_created_idx.

-- Outbox claim ordering tiebreak (item 29): the claim query orders by
-- (priority, available_at, created_at, id); extend the claim index with
-- id so the order is fully index-provided and deterministic.
drop index if exists outbox_claim_idx;
create index if not exists outbox_claim_idx
  on outbox_events (priority, available_at, created_at, id)
  where status = 'pending';

-- Retention sweep support (src/lib/retention.ts): sent-outbox and
-- read-notification deletes scan by their terminal timestamps.
-- admin_audit_log already has (created_at desc, id desc).
create index if not exists outbox_sent_retention_idx
  on outbox_events (sent_at) where status = 'sent';
create index if not exists notifications_read_retention_idx
  on notifications (read_at) where read_at is not null;
create index if not exists item_views_viewed_on_idx
  on item_views (viewed_on);
