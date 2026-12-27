-- Best-practices wave 1, group A (queue core): outbox claim/lease + dedupe +
-- priority lanes, notification 'sending' claim state, broadcast idempotency.
-- Additive + idempotent: every statement is safe to re-run at boot. Later wave-1
-- groups append their indexes to this same file. Money invariants untouched.

-- 1. Outbox claim/lease columns. dedupe_key collapses duplicate pending/
--    processing jobs for the same logical work (execute_draw:{itemId},
--    poll_stars_topup:{topupRequestId}, send_notification:{notificationId});
--    claimed_at/claim_token implement the lease (a worker may only mark a row
--    it still holds the token for; stale leases are reaped back to pending);
--    priority orders lanes (lower = sooner: draw 0, poll 10, transactional
--    notification 20, broadcast/watchlist 30); last_error is the truncated
--    most-recent failure for the DLQ view.
alter table outbox_events add column if not exists dedupe_key text;
alter table outbox_events add column if not exists claimed_at timestamptz;
alter table outbox_events add column if not exists claim_token uuid;
alter table outbox_events add column if not exists last_error text;
alter table outbox_events add column if not exists priority integer not null default 20;

-- Status gains 'processing' (claimed, lease held). Drop/recreate idempotently:
-- re-running must not fail, and rows in any current status stay valid.
do $$
begin
  if exists (
    select 1 from pg_constraint
    where conname = 'outbox_events_status_check'
      and pg_get_constraintdef(oid) not like '%processing%'
  ) then
    alter table outbox_events drop constraint outbox_events_status_check;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'outbox_events_status_check') then
    alter table outbox_events add constraint outbox_events_status_check
      check (status in ('pending', 'processing', 'sent', 'failed'));
  end if;
end $$;

-- Backfill live rows created before this migration so dedupe/priority apply
-- to them too. Only the earliest row per derived key gets the key (existing
-- duplicates keep null and drain normally), so the unique index below can
-- never fail on pre-existing duplicate pending jobs. Idempotent: rows that
-- already have a key are untouched.
with derived as (
  select id,
         case type
           when 'execute_draw' then 'execute_draw:' || (payload->>'itemId')
           when 'poll_payment_confirmation'
             then 'poll_stars_topup:' || (payload->>'topupRequestId') || ':'
                  || coalesce(payload->>'pollAttempt', '0')
           when 'send_notification' then 'send_notification:' || (payload->>'notificationId')
         end as k,
         row_number() over (
           partition by case type
             when 'execute_draw' then 'execute_draw:' || (payload->>'itemId')
             when 'poll_payment_confirmation'
               then 'poll_stars_topup:' || (payload->>'topupRequestId') || ':'
                    || coalesce(payload->>'pollAttempt', '0')
             when 'send_notification' then 'send_notification:' || (payload->>'notificationId')
           end
           order by created_at, id
         ) as rn
  from outbox_events
  where dedupe_key is null and status in ('pending', 'processing')
)
update outbox_events o set dedupe_key = d.k
from derived d
where o.id = d.id and d.rn = 1 and d.k is not null and d.k not like '%:null%';

update outbox_events set priority = 0
where type = 'execute_draw' and status in ('pending', 'processing') and priority = 20;
update outbox_events set priority = 10
where type = 'poll_payment_confirmation' and status in ('pending', 'processing') and priority = 20;
update outbox_events o set priority = 30
from notifications n
where o.type = 'send_notification' and o.status in ('pending', 'processing')
  and o.priority = 20 and n.id::text = o.payload->>'notificationId'
  and (n.type = 'announcement' or n.type like 'watchlist\_%'
       or n.type like 'marketing%' or n.type like 'promo%');

-- One live job per dedupe key. Sent/failed rows fall out of the partial index,
-- so a later legitimate re-enqueue (e.g. admin requeue creates no new row, but
-- a fresh poll after expiry handling) is never blocked by history.
create unique index if not exists outbox_dedupe_live_uidx
  on outbox_events (dedupe_key)
  where dedupe_key is not null and status in ('pending', 'processing');

-- Claim scan: priority lane, then due time, then FIFO, pending rows only.
create index if not exists outbox_claim_idx
  on outbox_events (priority, available_at, created_at)
  where status = 'pending';

-- Lease reaper scan.
create index if not exists outbox_processing_claimed_idx
  on outbox_events (claimed_at)
  where status = 'processing';

-- 2. Notifications gain 'sending': claimed pending -> sending before the
--    Telegram call, so a duplicate/concurrent delivery job cannot resend.
--    A row stuck in 'sending' (crash mid-send) is returned to 'pending' by
--    sending_since lets a later retry reclaim a stale 'sending' row (crash
--    mid-send) while a fresh one means another worker is in flight.
do $$
begin
  if exists (
    select 1 from pg_constraint
    where conname = 'notifications_status_check'
      and pg_get_constraintdef(oid) not like '%sending%'
  ) then
    alter table notifications drop constraint notifications_status_check;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'notifications_status_check') then
    alter table notifications add constraint notifications_status_check
      check (status in ('pending', 'sending', 'sent', 'failed', 'skipped'));
  end if;
end $$;

alter table notifications add column if not exists sending_since timestamptz;

-- 3. Broadcast idempotency: a client Idempotency-Key is persisted on the
--    broadcast row; replaying the same key returns the original broadcast's
--    counts without re-fanning-out. Null keys (legacy clients) never collide.
alter table admin_broadcasts add column if not exists idempotency_key text;
create unique index if not exists admin_broadcasts_idempotency_uidx
  on admin_broadcasts (idempotency_key)
  where idempotency_key is not null;

-- ======================================================================
-- Group B (items 4, 5, 9, 12, 13, 30): set-based fan-out, broadcast
-- chunking, admin stats/leaderboard, balance covering index, limits.
-- Additive + idempotent like group A. Money invariants untouched; balance
-- stays ledger-derived (no maintained snapshot in this wave — see below).
-- ======================================================================

-- 4. Broadcast chunking/resume (item 9): persisted fan-out cursor +
--    completion marker. Each chunk transaction advances the cursor and the
--    recipient counts atomically with its notification/outbox inserts, so a
--    failed chunk rolls back whole and an Idempotency-Key retry resumes
--    exactly there. Backfill: pre-chunking broadcasts fanned out in one
--    transaction, so a row with final counts and no cursor is complete.
--    The guard (cursor null AND total_users > 0) keeps a re-run of this
--    file from ever marking a genuinely incomplete chunked broadcast
--    complete: those have either a cursor (≥1 chunk done) or zero counts.
alter table admin_broadcasts add column if not exists fanout_cursor_user_id bigint;
alter table admin_broadcasts add column if not exists fanout_completed_at timestamptz;
update admin_broadcasts
set fanout_completed_at = created_at
where fanout_completed_at is null
  and fanout_cursor_user_id is null
  and total_users > 0;

-- Per-user broadcast dedupe: at most one announcement record per
-- (broadcastId, user), enforced even if a resume overlaps a chunk that
-- actually committed. Historical rows cannot violate this (the old
-- fan-out was a single transaction per broadcast).
create unique index if not exists notifications_broadcast_user_uidx
  on notifications ((metadata->>'broadcastId'), user_id)
  where type = 'announcement' and metadata ? 'broadcastId';

-- 5. Watchlist alert scan (item 5; also listed under item 11 — created here
--    because the anti-join fan-out needs it, group C need not recreate):
--    item-first lookup for ending-soon/almost-full candidates.
create index if not exists watchlist_items_item_user_idx
  on watchlist_items (item_id, user_id);

-- Draw/refund fan-out (item 4): distinct participants / per-buyer counts
-- grouped by user within one item, keyset-chunked by user_id.
create index if not exists tickets_item_user_idx
  on tickets (item_id, user_id);

-- 6. Balance reads (item 13): covering index so balance sums, daily-spend
--    usage, referral earnings and activity pages are index-only. This
--    supersedes wallet_tx_user_created_idx's key with INCLUDE columns;
--    dropping the redundant narrower index is item 29 (after pg_stat).
--    A maintained balance snapshot is deliberately NOT introduced here:
--    every ledger write path would have to update it in-transaction plus
--    reconciliation would be needed; the covering index makes the derived
--    sum index-only instead. Balance is never cached.
create index if not exists wallet_tx_user_balance_cover_idx
  on wallet_transactions (user_id, created_at desc, id)
  include (amount_usd, type);

-- 7. Admin stats / timeseries / leaderboard (item 12): type-first ledger
--    aggregates, conditional top-up/withdrawal aggregates, day-bucket
--    range scans, and referrer group-by counts, all index-only where
--    possible.
create index if not exists wallet_tx_type_created_cover_idx
  on wallet_transactions (type, created_at)
  include (amount_usd);
create index if not exists wallet_topup_stats_cover_idx
  on wallet_topup_requests (status, method, currency)
  include (amount_rial, quoted_amount_usd);
create index if not exists wallet_topup_irr_confirmed_idx
  on wallet_topup_requests (confirmed_at)
  include (amount_rial)
  where currency = 'IRR' and status = 'confirmed';
create index if not exists withdrawal_stats_cover_idx
  on withdrawal_requests (status, currency)
  include (amount_usd, amount_rial, usd_held);
create index if not exists withdrawal_paid_reviewed_idx
  on withdrawal_requests (reviewed_at)
  include (amount_usd, amount_rial, currency)
  where status = 'paid';
create index if not exists tickets_created_idx
  on tickets (created_at);
create index if not exists draws_completed_at_idx
  on draws (completed_at)
  where completed_at is not null;
create index if not exists referrals_referrer_cover_idx
  on referrals (referrer_id, referred_id)
  include (bonus_awarded_at);

-- ======================================================================
-- Group C (items 6, 10, 11, 14): persisted rate limiting, remaining
-- indexes. Additive + idempotent like groups A/B. Money invariants
-- untouched; nothing here caches or alters a money path.
--
-- CONCURRENTLY note (item 11): the migration runner
-- (scripts/migrate.mjs) applies each file inside ONE transaction, and
-- CREATE INDEX CONCURRENTLY cannot run in a transaction block, so these
-- are plain CREATE INDEX IF NOT EXISTS. At current table sizes the brief
-- write lock is fine; before applying to a database with large tables,
-- pre-create these indexes CONCURRENTLY by hand (same names) — the
-- IF NOT EXISTS statements then no-op at boot.
-- ======================================================================

-- 8. Persisted rate-limit hits (item 6): admin login/setup + session
--    exchange budgets survive restarts/redeploys. Keys are SHA-256 hashes
--    (raw IPs are never stored); rows are pruned per key inside the limiter
--    transaction and wholesale (>1 day) by the reconciler.
create table if not exists rate_limit_hits (
  id bigint generated always as identity primary key,
  scope text not null,
  key_hash text not null,
  hit_at timestamptz not null default now()
);
create index if not exists rate_limit_hits_scope_key_idx
  on rate_limit_hits (scope, key_hash, hit_at desc);
create index if not exists rate_limit_hits_hit_at_idx
  on rate_limit_hits (hit_at);

-- 9. Per-user history lists (item 11): wallet withdrawals page and latest
--    KYC submission, both keyset/ordered by (created_at desc, id desc).
--    (Top-ups already have wallet_topup_user_created_idx from 0013;
--    watchlist (item_id,user_id) and the ledger covering index came with
--    group B above.)
create index if not exists withdrawal_user_created_idx
  on withdrawal_requests (user_id, created_at desc, id desc);
create index if not exists kyc_user_created_idx
  on kyc_submissions (user_id, created_at desc, id desc);

-- 10. Deadline/reconciler item scans: past-deadline claim (status='open'
--     and ends_at <= now()) and the stranded sold_out/drawing sweep.
create index if not exists items_open_ends_idx
  on items (ends_at, id)
  where status = 'open';
create index if not exists items_stranded_idx
  on items (id)
  where status in ('sold_out', 'drawing');

-- 11. Feed expression-order fix: the feed sorts by the EXPRESSION
--     (case when is_featured then 0 else 1 end) first (featured_rank), so
--     the 0010 indexes leading with is_featured desc do not match the
--     ORDER BY / keyset cursor tuple. These match each sort exactly.
--     The superseded 0010 feed indexes are dropped under item 29 after a
--     pg_stat check, not here.
create index if not exists items_feed_rank_ends_idx
  on items ((case when is_featured then 0 else 1 end), ends_at asc, id asc)
  where status = 'open' and is_paused = false;
create index if not exists items_feed_rank_newest_idx
  on items ((case when is_featured then 0 else 1 end), created_at desc, id desc)
  where status = 'open' and is_paused = false;
create index if not exists items_feed_rank_popular_idx
  on items ((case when is_featured then 0 else 1 end),
            tickets_sold desc, view_count desc, id desc)
  where status = 'open' and is_paused = false;
create index if not exists items_feed_rank_price_asc_idx
  on items ((case when is_featured then 0 else 1 end), ticket_price_usd asc, id asc)
  where status = 'open' and is_paused = false;
create index if not exists items_feed_rank_price_desc_idx
  on items ((case when is_featured then 0 else 1 end), ticket_price_usd desc, id desc)
  where status = 'open' and is_paused = false;

-- 12. Outbox payload item lookup: stranded-draw reconciler probes
--     execute_draw jobs by payload->>'itemId' (live + failed counts).
create index if not exists outbox_draw_item_idx
  on outbox_events (type, status, (payload->>'itemId'))
  where type = 'execute_draw';

-- 13. Pending-notification scan (readiness count / oldest pending).
create index if not exists notifications_pending_idx
  on notifications (status, created_at, id)
  where status = 'pending';

-- 14. Winners wall order: completed_at desc NULLS LAST, id desc (the 0010
--     draws_completed_idx has the default NULLS FIRST for DESC, which does
--     not match the query order).
create index if not exists draws_winners_idx
  on draws (completed_at desc nulls last, id desc)
  where status = 'completed';

-- 15. Admin history queues: status-filtered lists ordered by created_at
--     for ANY status (the 0009 partials only cover status='pending').
create index if not exists wallet_topup_status_created_idx
  on wallet_topup_requests (status, created_at, id);
create index if not exists withdrawal_status_created_idx
  on withdrawal_requests (status, created_at, id);
create index if not exists kyc_status_created_idx
  on kyc_submissions (status, created_at, id);
-- Admin items list order (featured first, newest first).
create index if not exists items_admin_list_idx
  on items (is_featured desc, created_at desc, id desc);

-- 16. Trigram search for %q% ILIKE on title/description/category (feed +
--     admin items). Guarded: if pg_trgm is unavailable or the migration
--     role cannot create extensions, skip the indexes with a notice
--     instead of failing the whole boot migration — search stays correct,
--     just sequential, until an operator enables the extension.
do $$
begin
  begin
    create extension if not exists pg_trgm;
  exception when insufficient_privilege or feature_not_supported or undefined_file then
    raise notice 'pg_trgm unavailable (%); skipping trigram indexes', sqlerrm;
  end;
  if exists (select 1 from pg_extension where extname = 'pg_trgm') then
    execute 'create index if not exists items_title_trgm_idx
               on items using gin (title gin_trgm_ops)';
    execute 'create index if not exists items_description_trgm_idx
               on items using gin (description gin_trgm_ops)';
    execute 'create index if not exists items_category_trgm_idx
               on items using gin (category gin_trgm_ops)';
  end if;
end $$;
