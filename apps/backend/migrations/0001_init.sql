-- Initial schema (plan.md: Postgres chosen over D1 for full transactional guarantees around
-- wallet balances and ticket purchases; see Concurrency control + Payments — Escrow sections).
--
-- Originally run by hand against the managed Postgres instance (before the migration runner in
-- apps/backend/scripts/migrate.mjs existed). IMPORTANT one-time step if that's the case for your
-- database: seed the tracking table so the runner doesn't try to re-apply this file (it isn't
-- idempotent -- `create table users` etc. will error if the tables already exist):
--
--   create table if not exists schema_migrations (
--     filename text primary key,
--     applied_at timestamptz not null default now()
--   );
--   insert into schema_migrations (filename) values ('0001_init.sql') on conflict do nothing;
--
-- Skip this on a genuinely fresh database -- just let the runner apply both files in order.

create extension if not exists pgcrypto;

-- Telegram identifies users; there is no separate signup/login for the Mini App (plan.md
-- Identity section). telegram_id is the primary key end-to-end, not a synthetic uuid.
create table users (
  telegram_id     bigint primary key,
  username        text,
  first_name      text,
  last_name       text,
  language_code   text,
  referred_by     bigint references users(telegram_id),
  kyc_status      text not null default 'none' check (kyc_status in ('none', 'pending', 'verified', 'rejected')),
  created_at      timestamptz not null default now()
);

-- One row per listing. ticket_price_usd/margin_pct/ticket_count default from platform settings
-- but are per-item overridable (plan.md Admin Panel — Per-item configurable fields).
create table items (
  id                  uuid primary key default gen_random_uuid(),
  title               text not null,
  description         text not null default '',
  image_url           text,
  value_usd           numeric(12, 2) not null check (value_usd > 0),
  ticket_price_usd     numeric(12, 2) not null default 1.00 check (ticket_price_usd > 0),
  margin_pct          numeric(5, 4) not null default 0.15,
  ticket_count        integer not null check (ticket_count > 0),
  tickets_sold        integer not null default 0 check (tickets_sold >= 0),
  -- reroll_threshold is derived from margin at listing-creation time, not directly editable
  -- (plan.md: "always computed fluidly from margin — not directly editable, to preserve the
  -- payout-safety guarantee"). Stored (not recomputed at read time) so a later admin change to
  -- the margin default doesn't silently move the floor under a listing that's already selling.
  reroll_threshold    integer not null check (reroll_threshold >= 0),
  status              text not null default 'open'
                       check (status in ('open', 'drawing', 'sold_out', 'completed', 'rerolled', 'refunded')),
  ends_at             timestamptz not null,
  created_at          timestamptz not null default now(),
  constraint tickets_sold_within_total check (tickets_sold <= ticket_count)
);

-- One row per sold ticket, not a counter — needed so a specific ticket_number can be drawn as
-- the winner and traced back to its owner (plan.md Trust & Fairness: verifiable draws).
create table tickets (
  id             uuid primary key default gen_random_uuid(),
  item_id        uuid not null references items(id),
  user_id        bigint not null references users(telegram_id),
  ticket_number  integer not null,
  created_at     timestamptz not null default now(),
  unique (item_id, ticket_number)
);

create index tickets_item_id_idx on tickets(item_id);
create index tickets_user_id_idx on tickets(user_id);

-- Append-only ledger; wallet balance is derived (sum of amount_usd per user), never stored as a
-- mutable column, so it can't drift out of sync with its own history (plan.md Payments — Escrow
-- & Payout Model: "the existing wallet ledger doubles as the escrow record").
create table wallet_transactions (
  id            uuid primary key default gen_random_uuid(),
  user_id       bigint not null references users(telegram_id),
  amount_usd    numeric(12, 2) not null,  -- positive = credit, negative = debit
  type          text not null check (type in (
                  'topup_crypto', 'topup_stars', 'topup_irr',
                  'ticket_purchase', 'refund', 'payout',
                  'referral_bonus', 'first_charge_bonus'
                )),
  reference_id  uuid,  -- points at items.id, tickets.id, or draws.id depending on `type`
  metadata      jsonb not null default '{}',
  created_at    timestamptz not null default now()
);

create index wallet_transactions_user_id_idx on wallet_transactions(user_id);

-- One row per item once its draw resolves. `seed` is the verifiable randomness input so a
-- winner can be independently checked (plan.md Trust & Fairness — draw randomness is still an
-- open question on the *mechanism*; this table's shape works for commit-reveal or VRF alike).
create table draws (
  id                    uuid primary key default gen_random_uuid(),
  item_id               uuid not null unique references items(id),
  winning_ticket_number integer,
  winner_user_id        bigint references users(telegram_id),
  seed                  text not null,
  status                text not null default 'pending' check (status in ('pending', 'completed', 'rerolled')),
  created_at            timestamptz not null default now(),
  completed_at          timestamptz
);

-- One referral relationship per referred user (plan.md Abuse prevention: "one referral
-- attribution per new Telegram user ID"). users.referred_by is the read path for "who referred
-- me"; this table exists for the referrer's-side query ("who did I refer") and to timestamp it.
create table referrals (
  referrer_id  bigint not null references users(telegram_id),
  referred_id  bigint primary key references users(telegram_id),
  created_at   timestamptz not null default now()
);

create index referrals_referrer_id_idx on referrals(referrer_id);

-- Platform-wide admin settings (plan.md Admin Panel — Platform-wide settings). Single-row table
-- rather than a key/value table since the set of settings is small and fixed.
create table platform_settings (
  id                          boolean primary key default true check (id),  -- enforces single row
  usd_to_toman_rate           numeric(12, 2) not null,
  default_ticket_price_usd    numeric(12, 2) not null default 1.00,
  default_margin_pct          numeric(5, 4) not null default 0.15,
  updated_at                  timestamptz not null default now()
);
