-- 0020: per-user notification language (en/fa).
-- language is null while unset; language_explicit marks a deliberate
-- PUT /api/me/language choice that Telegram language_code seeding must
-- never overwrite. Existing fa* Telegram users are seeded to 'fa' here
-- (not explicit); everyone else stays null and defaults to 'en'.
-- Additive + idempotent.
alter table users add column if not exists language text;
alter table users add column if not exists language_explicit boolean not null default false;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'users_language_check'
  ) then
    alter table users
      add constraint users_language_check check (language is null or language in ('en', 'fa'));
  end if;
end $$;

update users
set language = 'fa'
where language is null
  and language_explicit = false
  and language_code ilike 'fa%';
