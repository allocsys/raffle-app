-- A channel owner asks to move a sponsor profile to their account; the
-- account that holds it approves or declines from a bot message. Nothing
-- moves without that approval.
create table if not exists sponsor_claim_requests (
  id uuid primary key default gen_random_uuid(),
  sponsor_id uuid not null references sponsors(id) on delete cascade,
  from_user_id bigint not null,
  to_user_id bigint not null,
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'declined', 'cancelled')),
  expires_at timestamptz not null,
  decided_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index if not exists sponsor_claim_requests_pending_uidx
  on sponsor_claim_requests (sponsor_id) where status = 'pending';
