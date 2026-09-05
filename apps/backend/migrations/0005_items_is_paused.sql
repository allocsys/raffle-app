-- Admin-controlled pause/resume for listings (apps/admin/src/screens/Listings.tsx,
-- ListingRow.tsx pause/resume toggle -- previously only flipped local mock state).
--
-- Deliberately NOT added to items.status's existing check constraint
-- (open/drawing/sold_out/completed/rerolled/refunded, migrations/0001_init.sql) -- that enum
-- represents lifecycle stage driven by the sales/draw process, whereas pause is a separate
-- admin-override axis that only makes sense while status = 'open' (drawing/sold_out/completed/
-- rerolled/refunded items can't be "paused" in any meaningful sense). Keeping it a distinct
-- boolean avoids touching every existing `status = 'open'` check across the codebase
-- (apps/backend/src/api/routes/items.ts, tickets.ts) -- those add `and is_paused = false`
-- alongside the existing status check instead of needing a new enum value threaded through.
--
-- not null default false so every existing row (and every future insert that doesn't set it
-- explicitly) is unambiguously "not paused" -- no nullable tri-state to handle downstream.
alter table items
  add column is_paused boolean not null default false;
