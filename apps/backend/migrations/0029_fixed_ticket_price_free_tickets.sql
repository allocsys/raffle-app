-- Tickets have one fixed toman price. Each raffle locks its USD equivalent when created.
alter table platform_settings
  add column if not exists ticket_price_toman integer not null default 100000
    check (ticket_price_toman >= 1000);
alter table items add column if not exists ticket_price_toman integer;
alter table campaigns add column if not exists ticket_price_toman integer;
-- Referral reward: one free ticket per 5 invited friends who bought a ticket.
create table if not exists referral_free_tickets (
  id uuid primary key default gen_random_uuid(),
  user_id bigint not null references users (telegram_id) on delete cascade,
  milestone integer not null check (milestone > 0),
  granted_at timestamptz not null default now(),
  used_at timestamptz,
  item_id uuid,
  unique (user_id, milestone)
);
create index if not exists referral_free_tickets_item on referral_free_tickets (item_id)
  where item_id is not null;
