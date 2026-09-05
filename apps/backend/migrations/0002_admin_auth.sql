-- Admin Panel auth (plan.md Admin Panel: "admin access shouldn't ride on a Telegram identity").
-- Entirely separate from `users` (Telegram end-users, migrations/0001_init.sql) -- no
-- relationship between the two tables. The frontend login form uses a single combined
-- identifier field that accepts either username or email (design decision, not two separate
-- inputs); both are unique here so that lookup ("where lower(username) = ... or lower(email)
-- = ...") is always unambiguous.
--
-- Applied automatically by CI (.github/workflows/deploy.yml's `migrate` job) whenever this
-- file changes on push to main, or by hand via `npm run migrate` (apps/backend/scripts/migrate.mjs).
-- Both track applied files in a `schema_migrations` table, so re-running is always safe.

create table admins (
  id                    uuid primary key default gen_random_uuid(),
  username              text not null unique,
  email                 text not null unique,
  -- PBKDF2-SHA256 via Web Crypto (crypto.subtle) -- see apps/backend/src/lib/auth/password.ts.
  -- No bcrypt/argon2: this runs in the Cloudflare Workers runtime, not Node, so no native
  -- hashing library is usable here.
  password_hash         text not null,  -- base64-encoded derived key
  password_salt         text not null,  -- base64-encoded random salt, unique per admin
  password_iterations   integer not null default 100000,
  created_at            timestamptz not null default now(),
  last_login_at         timestamptz
);
