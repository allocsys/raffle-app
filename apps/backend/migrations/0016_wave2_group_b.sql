-- Wave-2 group B (items 23/24): notification delivery staleness +
-- watchlist pagination index. Additive + idempotent; money invariants
-- untouched. (0016 is group B's file; group C coordinates after it.)

-- 1. Notification staleness (item 24): each notification carries the
--    moment after which Telegram delivery is suppressed (marked
--    'skipped', in-app record kept). Set at enqueue from the per-type
--    TTL in src/lib/notificationStaleness.ts. Backfill pending rows
--    with the same TTLs so already-queued stale alerts expire instead
--    of sending late on first deploy.
alter table notifications add column if not exists expires_at timestamptz;

update notifications
set expires_at = created_at + case
  when type in ('watchlist_ending_soon', 'item_ending') then interval '1 hour'
  when type in ('watchlist_almost_full', 'item_started') then interval '6 hours'
  when type = 'announcement' or type like 'marketing%' or type like 'promo%'
    then interval '1 day'
  when type like 'topup\_%' or type like 'withdrawal\_%' or type like 'kyc\_%'
    or type like 'referral\_%' or type like 'account\_%'
    or type = 'admin_adjustment'
    then interval '30 days'
  else interval '7 days'
end
where expires_at is null and status in ('pending', 'sending');

-- Reconciler expiry sweep + delivery checks scan pending by expiry.
create index if not exists notifications_pending_expires_idx
  on notifications (expires_at) where status = 'pending';

-- 2. Watchlist GET keyset pagination (item 23): newest-first per user
--    with item_id tiebreaker.
create index if not exists watchlist_items_user_created_idx
  on watchlist_items (user_id, created_at desc, item_id desc);
