-- Audit fixes (allocsys/raffle-app main@3be9937 audit, 26 Dec 2026): manual money flows,
-- canonical reroll units, idempotency/ledger uniqueness, commit-reveal draws, outbox,
-- withdrawals, manual KYC, referral codes/bonuses, admin audit log, notifications.
-- Applied migrations 0001-0008 are untouched; everything here is additive or a data fix.

-- 1. Reroll threshold canonical unit = REQUIRED TICKET COUNT to cover the payout:
--    ceil(value_usd / ticket_price_usd). Old rows stored a whole percent (e.g. 87), which the
--    draw consumer compared against a ticket count. Recompute every existing row from its own
--    value/price so the stored unit is unambiguous from now on.
update items
set reroll_threshold = ceil(value_usd / ticket_price_usd)::integer;

-- Commit-reveal draw fairness: seed is generated at item creation, only its SHA-256 hash is
-- published (draw_seed_hash); draw_seed_secret is revealed in draws.seed/transcript at draw
-- time. Nullable because pre-existing items were created before commitments existed; those
-- legacy items get a seed at draw time with no prior commitment (see consumer.ts / README).
alter table items add column draw_seed_hash text;
alter table items add column draw_seed_secret text;

alter table draws add column seed_hash text;
alter table draws add column transcript jsonb;

-- 2. Admins: enabled flag (checked on every authenticated admin request) and a singleton
--    first-admin setup lock. The lock row's primary key makes concurrent setup requests
--    serialize: exactly one insert wins. Seed the lock if an admin already exists so setup
--    stays closed on upgraded databases.
alter table admins add column is_enabled boolean not null default true;
create table admin_setup_lock (
  id boolean primary key default true check (id),
  admin_id uuid references admins(id),
  claimed_at timestamptz not null default now()
);
insert into admin_setup_lock (id, admin_id)
select true, id from admins order by created_at asc limit 1
on conflict (id) do nothing;

-- 3. Ledger: idempotency keys + one-credit-per-reference uniqueness + manual-flow types.
alter table wallet_transactions add column idempotency_key text;
alter table wallet_transactions drop constraint if exists wallet_transactions_type_check;
alter table wallet_transactions add constraint wallet_transactions_type_check check (type in (
  'topup_crypto', 'topup_stars', 'topup_irr', 'topup_manual',
  'ticket_purchase', 'refund', 'payout',
  'referral_bonus', 'first_charge_bonus',
  'withdrawal_hold', 'withdrawal_refund'
));
create unique index wallet_tx_idempotency_uidx
  on wallet_transactions (user_id, idempotency_key) where idempotency_key is not null;
-- Exactly-once credits/debits tied to a reference (top-up request, item refund/payout,
-- withdrawal hold/refund, bonuses). ticket_purchase is excluded: repeat purchases of the
-- same item are legitimate and are deduplicated by idempotency_key instead.
create unique index wallet_tx_reference_uidx
  on wallet_transactions (user_id, type, reference_id)
  where reference_id is not null and type in (
    'topup_crypto', 'topup_stars', 'topup_irr', 'topup_manual',
    'refund', 'payout', 'referral_bonus', 'first_charge_bonus',
    'withdrawal_hold', 'withdrawal_refund'
  );

-- 4. Top-up requests: manual flow + Stars quote-lock + bounded polling/expiry + review trail.
alter table wallet_topup_requests drop constraint if exists wallet_topup_requests_method_check;
alter table wallet_topup_requests add constraint wallet_topup_requests_method_check
  check (method in ('usdt', 'bnb', 'stars', 'irr', 'manual'));
alter table wallet_topup_requests drop constraint if exists wallet_topup_requests_status_check;
alter table wallet_topup_requests add constraint wallet_topup_requests_status_check
  check (status in ('pending', 'confirmed', 'failed', 'expired', 'rejected'));
alter table wallet_topup_requests
  add column manual_method text,
  add column reference_note text,
  add column receipt_url text,
  add column quoted_rate numeric(10, 6),
  add column quoted_amount_usd numeric(12, 2),
  add column provider_charge_id text,
  add column expires_at timestamptz,
  add column poll_attempts integer not null default 0,
  add column reviewed_by uuid references admins(id),
  add column reviewed_at timestamptz,
  add column review_note text;
-- A Telegram charge ID can credit exactly one request, ever.
create unique index wallet_topup_charge_uidx
  on wallet_topup_requests (provider_charge_id) where provider_charge_id is not null;
-- Same manual receipt reference cannot be claimed twice while pending/confirmed.
create unique index wallet_topup_receipt_uidx
  on wallet_topup_requests (reference_note)
  where method = 'manual' and reference_note is not null and status in ('pending', 'confirmed');
create index wallet_topup_pending_idx
  on wallet_topup_requests (status, created_at) where status = 'pending';

-- 5. Referral codes (opaque, replaces raw Telegram IDs in links) + bonus bookkeeping.
alter table users add column referral_code text;
update users
set referral_code = substr(md5(random()::text || telegram_id::text || clock_timestamp()::text), 1, 12)
where referral_code is null;
create unique index users_referral_code_uidx on users (referral_code) where referral_code is not null;
alter table referrals
  add column bonus_reference uuid not null default gen_random_uuid(),
  add column bonus_amount_usd numeric(12, 2),
  add column bonus_awarded_at timestamptz;
create unique index referrals_bonus_reference_uidx on referrals (bonus_reference);
alter table platform_settings
  add column referral_bonus_usd numeric(12, 2) not null default 1.00;

-- 6. Manual withdrawals: balance is held (debited) at request time, admin marks paid
--    (no further ledger movement) or rejects (exactly-one refund credit).
create table withdrawal_requests (
  id uuid primary key default gen_random_uuid(),
  user_id bigint not null references users(telegram_id),
  amount_usd numeric(12, 2) not null check (amount_usd > 0),
  method text not null check (method in ('manual', 'bank', 'crypto', 'irr', 'other')),
  destination text not null,
  note text,
  status text not null default 'pending'
    check (status in ('pending', 'paid', 'rejected', 'cancelled')),
  idempotency_key text,
  reviewed_by uuid references admins(id),
  reviewed_at timestamptz,
  review_note text,
  created_at timestamptz not null default now()
);
create unique index withdrawal_idempotency_uidx
  on withdrawal_requests (user_id, idempotency_key) where idempotency_key is not null;
create index withdrawal_pending_idx
  on withdrawal_requests (status, created_at) where status = 'pending';

-- 7. Optional manual KYC. Submitting/pending/rejected does NOT block buying (product rule);
--    it only records an admin-reviewed status on users.kyc_status.
create table kyc_submissions (
  id uuid primary key default gen_random_uuid(),
  user_id bigint not null references users(telegram_id),
  full_name text,
  date_of_birth date,
  document_type text not null,
  document_url text,
  document_reference text,
  document_file_name text,
  -- SHA-256 of the submitted document data URL. The raw documentDataUrl is NEVER stored
  -- (retention decision: metadata + hash only, see README/report).
  document_sha256 text,
  note text,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  reviewed_by uuid references admins(id),
  reviewed_at timestamptz,
  review_note text,
  created_at timestamptz not null default now()
);
create index kyc_pending_idx on kyc_submissions (status, created_at) where status = 'pending';

-- 8. Admin audit log: every admin mutation writes one row in the same transaction.
create table admin_audit_log (
  id uuid primary key default gen_random_uuid(),
  admin_id uuid references admins(id),
  action text not null,
  entity_type text not null,
  entity_id text,
  metadata jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index admin_audit_log_created_idx on admin_audit_log (created_at desc);

-- 9. Transactional outbox + notification records. Queue sends happen after commit by
--    dispatching outbox rows; the cron reconciler retries anything still pending, so a
--    failed queue send can no longer strand a sold-out item or a notification.
create table outbox_events (
  id uuid primary key default gen_random_uuid(),
  type text not null,
  payload jsonb not null default '{}',
  status text not null default 'pending' check (status in ('pending', 'sent', 'failed')),
  attempts integer not null default 0,
  available_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  sent_at timestamptz
);
create index outbox_pending_idx on outbox_events (available_at) where status = 'pending';

create table notifications (
  id uuid primary key default gen_random_uuid(),
  user_id bigint not null references users(telegram_id),
  type text not null,
  title text not null,
  body text not null,
  metadata jsonb not null default '{}',
  status text not null default 'pending' check (status in ('pending', 'sent', 'failed')),
  attempts integer not null default 0,
  created_at timestamptz not null default now(),
  sent_at timestamptz
);
create index notifications_user_idx on notifications (user_id, created_at desc);
