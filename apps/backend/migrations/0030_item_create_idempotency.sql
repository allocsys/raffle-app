-- Retrying an admin "create listing" after a lost response must not create a
-- second item. The key is optional; older clients and agents send none.
alter table items add column if not exists create_idempotency_key text;
create unique index if not exists items_create_idempotency_key_idx
  on items (create_idempotency_key) where create_idempotency_key is not null;
