-- Raising or removing a daily limit waits 24h; a pending_*_at marks a queued change
-- (a null pending value then means "remove the limit"). Plus 18+ self-declaration.
alter table users
  add column if not exists pending_deposit_limit_usd numeric(12, 2),
  add column if not exists pending_deposit_limit_at timestamptz,
  add column if not exists pending_ticket_spend_limit_usd numeric(12, 2),
  add column if not exists pending_ticket_spend_limit_at timestamptz,
  add column if not exists age_confirmed_at timestamptz;
