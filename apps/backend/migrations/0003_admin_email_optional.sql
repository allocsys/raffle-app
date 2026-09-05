-- Makes email optional for admin accounts -- the setup form originally required both username
-- and email, but there's no actual need for an admin to have an email on file (no password-reset-
-- via-email flow exists, and login already supports username-only via the combined
-- username-or-email identifier field). UNIQUE still holds: Postgres treats every NULL as distinct
-- from every other NULL, so multiple admins can each have a null email without violating the
-- unique constraint added in 0002.
alter table admins alter column email drop not null;
