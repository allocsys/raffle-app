-- platform_settings (migrations/0001_init.sql) was created with the single-row shape but never
-- seeded and never tracked WHO last changed it -- apps/admin/src/screens/Settings.tsx's mock UI
-- shows a "Last updated by {admin} on {date}" caption, so the real table needs a way to answer
-- that. Nullable because the seed row below is inserted by this migration, not by an admin.
alter table platform_settings
  add column updated_by uuid references admins(id);

-- Seed the one-and-only row so GET /admin/settings always has something to read (the
-- `id boolean primary key default true check (id)` trick only enforces at-most-one-row, it
-- doesn't create one). Values match the admin panel's pre-existing MOCK_SETTINGS
-- (apps/admin/src/lib/mockData.ts) so a real admin logging in for the first time sees the same
-- numbers they already saw in the mock, not an unexplained jump.
--
-- `on conflict do nothing` makes this safe to leave in place even though migrations here don't
-- re-run once applied (see schema_migrations, migrations/0002_admin_auth.sql's header comment) --
-- cheap insurance against a future hand-edit of schema_migrations.
insert into platform_settings (id, usd_to_toman_rate, default_ticket_price_usd, default_margin_pct)
values (true, 579000.00, 1.00, 0.15)
on conflict (id) do nothing;
