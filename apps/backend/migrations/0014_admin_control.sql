-- Admin control: balance adjustments, user bans, item pause/resume/end,
-- audit-log browsing, broadcast announcements, CSV exports.
-- Additive + idempotent: every statement is safe to re-run at boot.
-- Money invariants from 0009-0013 (ledger uniqueness, idempotency, row locks,
-- commit-reveal) are untouched; admin_adjustment joins the ledger type list and
-- is deduplicated by the existing (user_id, idempotency_key) unique index.

-- 1. User ban state. banned_at is the enforcement flag (null = not banned);
--    ban_reason is admin-only context, cleared on unban. Pending top-up /
--    withdrawal rows of a banned user are NOT touched: they stay admin-actionable
--    (no auto-cancel of money already held/claimed).
alter table users add column if not exists banned_at timestamptz;
alter table users add column if not exists ban_reason text;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'users_ban_reason_len_check') then
    alter table users add constraint users_ban_reason_len_check
      check (ban_reason is null or char_length(ban_reason) <= 500);
  end if;
end $$;
create index if not exists users_banned_idx on users (banned_at) where banned_at is not null;

-- 2. Ledger: admin balance adjustments are first-class ledger rows (signed,
--    reason + admin + balance-after in metadata). Exactly-once comes from the
--    namespaced idempotency_key ('admin_adjustment:<client key>') under the
--    existing wallet_tx_idempotency_uidx; the reference-uniqueness index is
--    deliberately not extended (adjustments have no single reference entity).
alter table wallet_transactions drop constraint if exists wallet_transactions_type_check;
alter table wallet_transactions add constraint wallet_transactions_type_check check (type in (
  'topup_crypto', 'topup_stars', 'topup_irr', 'topup_manual',
  'ticket_purchase', 'refund', 'payout',
  'referral_bonus', 'first_charge_bonus',
  'withdrawal_hold', 'withdrawal_refund',
  'admin_adjustment'
));

-- 3. Broadcast announcements: one row per broadcast, persisted so the rate
--    limit (min interval + hourly cap, enforced in the route under an advisory
--    lock) survives restarts and multiple isolates. Notification rows fan out
--    from here; recipients = users whose marketing preference allows Telegram
--    delivery (muted users still get the in-app record as 'skipped').
create table if not exists admin_broadcasts (
  id uuid primary key default gen_random_uuid(),
  admin_id uuid references admins(id),
  title text not null check (char_length(title) between 1 and 100),
  body text not null check (char_length(body) between 1 and 2000),
  recipients integer not null default 0 check (recipients >= 0),
  total_users integer not null default 0 check (total_users >= 0),
  created_at timestamptz not null default now()
);
create index if not exists admin_broadcasts_created_idx
  on admin_broadcasts (created_at desc);

-- 4. Audit-log browsing: stable keyset pagination on (created_at, id) desc.
create index if not exists admin_audit_log_created_id_idx
  on admin_audit_log (created_at desc, id desc);
