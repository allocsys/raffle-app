import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";

// Postgres integration tests for the money-path invariants (ledger exactly-once,
// idempotency uniqueness, manual-receipt uniqueness, item-view dedupe, migration
// 0010 schema). They need a real, migrated Postgres and are SKIPPED unless
// TEST_DATABASE_URL points at a disposable test database, e.g.:
//   DATABASE_URL=<test-db> npm run migrate
//   TEST_DATABASE_URL=<test-db> npm test
// Never point this at production: it inserts and deletes fixture rows.
const url = process.env.TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;

suite("money paths (Postgres integration)", () => {
  const sql = postgres(url as string, { max: 4 });
  const userId = 9_000_000_000 + Math.floor(Math.random() * 1_000_000);
  let itemId = "";

  beforeAll(async () => {
    await sql`insert into users (telegram_id, username) values (${userId}, 'integration-test')
      on conflict (telegram_id) do nothing`;
    const [item] = await sql<{ id: string }[]>`
      insert into items (title, value_usd, ticket_price_usd, ticket_count, reroll_threshold,
        ends_at, category, tags, is_featured, starts_at)
      values ('integration item', 100, 1, 115, 100, now() + interval '1 day',
        'test', ${sql.array(["integration"])}, true, now() - interval '1 hour')
      returning id`;
    itemId = item?.id ?? "";
  });

  afterAll(async () => {
    await sql`delete from item_views where user_id = ${userId}`;
    await sql`delete from wallet_transactions where user_id = ${userId}`;
    await sql`delete from wallet_topup_requests where user_id = ${userId}`;
    await sql`delete from notification_preferences where user_id = ${userId}`;
    await sql`delete from items where id = ${itemId}`;
    await sql`delete from users where telegram_id = ${userId}`;
    await sql.end({ timeout: 5 });
  });

  it("migration 0010 columns exist with safe defaults", async () => {
    const [row] = await sql<{ category: string; tags: string[]; is_featured: boolean; view_count: string }[]>`
      select category, tags, is_featured, view_count from items where id = ${itemId}`;
    expect(row?.category).toBe("test");
    expect(row?.tags).toEqual(["integration"]);
    expect(row?.is_featured).toBe(true);
    expect(Number(row?.view_count)).toBe(0);
  });

  it("ledger exactly-once: same type+reference cannot credit twice", async () => {
    await sql`insert into wallet_transactions (user_id, amount_usd, type, reference_id)
      values (${userId}, 10, 'topup_manual', ${itemId})`;
    await expect(
      sql`insert into wallet_transactions (user_id, amount_usd, type, reference_id)
        values (${userId}, 10, 'topup_manual', ${itemId})`,
    ).rejects.toThrow();
  });

  it("idempotency key cannot be reused for a second debit", async () => {
    await sql`insert into wallet_transactions (user_id, amount_usd, type, reference_id, idempotency_key)
      values (${userId}, -1, 'ticket_purchase', ${itemId}, 'integration-key-1')`;
    await expect(
      sql`insert into wallet_transactions (user_id, amount_usd, type, reference_id, idempotency_key)
        values (${userId}, -1, 'ticket_purchase', ${itemId}, 'integration-key-1')`,
    ).rejects.toThrow();
  });

  it("manual receipt reference cannot be claimed twice while pending", async () => {
    const ref = `integration-receipt-${userId}`;
    await sql`insert into wallet_topup_requests (user_id, method, status, requested_amount, manual_method, reference_note)
      values (${userId}, 'manual', 'pending', 10, 'bank_transfer', ${ref})`;
    await expect(
      sql`insert into wallet_topup_requests (user_id, method, status, requested_amount, manual_method, reference_note)
        values (${userId}, 'manual', 'pending', 10, 'bank_transfer', ${ref})`,
    ).rejects.toThrow();
  });

  it("item view dedupes per user per day", async () => {
    const first = await sql`insert into item_views (item_id, user_id) values (${itemId}, ${userId})
      on conflict (item_id, user_id, viewed_on) do nothing returning item_id`;
    const second = await sql`insert into item_views (item_id, user_id) values (${itemId}, ${userId})
      on conflict (item_id, user_id, viewed_on) do nothing returning item_id`;
    expect(first.length).toBe(1);
    expect(second.length).toBe(0);
  });

  it("notification preferences upsert round-trips", async () => {
    await sql`insert into notification_preferences (user_id, marketing)
      values (${userId}, true)
      on conflict (user_id) do update set marketing = excluded.marketing`;
    const [row] = await sql<{ draw_results: boolean; marketing: boolean }[]>`
      select draw_results, marketing from notification_preferences where user_id = ${userId}`;
    expect(row).toEqual({ draw_results: true, marketing: true });
  });
});
