-- 0021: scoped agent tokens for the admin API.
-- An agent token is a long-lived, narrowly-scoped credential an automated
-- agent (not a human admin) presents as `Authorization: Bearer rfa_...`.
-- Only the SHA-256 hash is stored; the raw token is shown exactly once at
-- creation. Scopes are an allowlist (see lib/auth/agentTokens.ts): money
-- movement, approvals, bans, broadcast and token management are never
-- reachable with an agent token, whatever scopes it holds.
-- admin_audit_log gains actor columns so agent actions are attributed to
-- the token (actor_type='agent', actor_id=agent_tokens.id,
-- actor_name=token name) with admin_id null, instead of impersonating the
-- admin who minted the token. Existing rows keep actor_* null (admin or
-- system, as before). Additive + idempotent.
create table if not exists agent_tokens (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  token_hash text not null unique,
  scopes text[] not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz,
  last_used_at timestamptz,
  revoked_at timestamptz,
  created_by uuid references admins(id),
  constraint agent_tokens_name_check
    check (char_length(btrim(name)) between 1 and 80),
  constraint agent_tokens_scopes_check
    check (
      cardinality(scopes) between 1 and 4
      and scopes <@ array['items:write', 'settings:write', 'reports:read', 'queues:read']::text[]
    ),
  constraint agent_tokens_expiry_check
    check (expires_at is null or expires_at > created_at)
);
create index if not exists agent_tokens_created_idx
  on agent_tokens (created_at desc, id desc);

alter table admin_audit_log add column if not exists actor_type text;
alter table admin_audit_log add column if not exists actor_id uuid;
alter table admin_audit_log add column if not exists actor_name text;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'admin_audit_log_actor_type_check'
  ) then
    alter table admin_audit_log
      add constraint admin_audit_log_actor_type_check
      check (actor_type is null or actor_type in ('admin', 'agent', 'system'));
  end if;
end $$;
