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
        'test', ${["integration"]}::text[], true, now() - interval '1 hour')
      returning id`;
    itemId = item?.id ?? "";
  });

  afterAll(async () => {
    await sql`delete from item_views where user_id = ${userId}`;
    await sql`delete from wallet_transactions where user_id = ${userId}`;
    await sql`delete from wallet_topup_requests where user_id = ${userId}`;
    await sql`delete from notification_preferences where user_id = ${userId}`;
    await sql`delete from watchlist_alerts where user_id = ${userId}`;
    await sql`delete from notifications where user_id = ${userId}`;
    await sql`delete from admin_broadcasts where title = ${"integration-broadcast-" + userId}`;
    await sql`delete from items where id = ${itemId}`;
    await sql`delete from users where telegram_id = ${userId}`;
    await sql.end({ timeout: 5 });
  });

  it("migration 0010 columns exist with safe defaults", async () => {
    const [row] = await sql<
      { category: string; tags: string[]; is_featured: boolean; view_count: string }[]
    >`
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

  it("migration 0013: notification read_at starts null and first read sticks", async () => {
    const [n] = await sql<{ id: string; read_at: Date | null }[]>`
      insert into notifications (user_id, type, title, body)
      values (${userId}, 'test', 't', 'b') returning id, read_at`;
    expect(n?.read_at).toBeNull();
    const [first] = await sql<{ read_at: Date }[]>`
      update notifications set read_at = coalesce(read_at, now())
      where id = ${n?.id ?? ""} and user_id = ${userId} returning read_at`;
    const [second] = await sql<{ read_at: Date }[]>`
      update notifications set read_at = coalesce(read_at, now() + interval '1 hour')
      where id = ${n?.id ?? ""} and user_id = ${userId} returning read_at`;
    expect(new Date(second?.read_at as Date).getTime()).toBe(
      new Date(first?.read_at as Date).getTime(),
    );
  });

  it("migration 0013: limits default null, positive-only; config defaults empty", async () => {
    const [user] = await sql<
      { daily_deposit_limit_usd: string | null; daily_ticket_spend_limit_usd: string | null }[]
    >`select daily_deposit_limit_usd, daily_ticket_spend_limit_usd
      from users where telegram_id = ${userId}`;
    expect(user).toEqual({ daily_deposit_limit_usd: null, daily_ticket_spend_limit_usd: null });
    await expect(
      sql`update users set daily_deposit_limit_usd = 0 where telegram_id = ${userId}`,
    ).rejects.toThrow();
    const [settings] = await sql<{ payment_instructions: unknown }[]>`
      select payment_instructions from platform_settings where id = true`;
    expect(settings?.payment_instructions).toBeTypeOf("object");
  });

  it("migration 0013: watchlist alert dedupe claims each kind once", async () => {
    const first = await sql`
      insert into watchlist_alerts (user_id, item_id, kind)
      values (${userId}, ${itemId}, 'ending_soon')
      on conflict (user_id, item_id, kind) do nothing returning user_id`;
    const second = await sql`
      insert into watchlist_alerts (user_id, item_id, kind)
      values (${userId}, ${itemId}, 'ending_soon')
      on conflict (user_id, item_id, kind) do nothing returning user_id`;
    const otherKind = await sql`
      insert into watchlist_alerts (user_id, item_id, kind)
      values (${userId}, ${itemId}, 'almost_full')
      on conflict (user_id, item_id, kind) do nothing returning user_id`;
    expect(first.length).toBe(1);
    expect(second.length).toBe(0);
    expect(otherKind.length).toBe(1);
  });

  it("migration 0014: ban columns default null; admin_adjustment ledger + idempotency", async () => {
    const [user] = await sql<{ banned_at: Date | null; ban_reason: string | null }[]>`
      select banned_at, ban_reason from users where telegram_id = ${userId}`;
    expect(user).toEqual({ banned_at: null, ban_reason: null });
    const key = `admin_adjustment:integration-${userId}`;
    await sql`insert into wallet_transactions (user_id, amount_usd, type, idempotency_key, metadata)
      values (${userId}, 5, 'admin_adjustment', ${key},
              ${sql.json({ reason: "integration", balanceAfterUsd: 5 })})`;
    // Same namespaced key can never credit twice (adjust-balance replay guard).
    await expect(
      sql`insert into wallet_transactions (user_id, amount_usd, type, idempotency_key)
        values (${userId}, 5, 'admin_adjustment', ${key})`,
    ).rejects.toThrow();
  });

  it("migration 0014: broadcast row persists for the rate limit", async () => {
    const [row] = await sql<{ recipients: number; total_users: number }[]>`
      insert into admin_broadcasts (title, body, recipients, total_users)
      values (${"integration-broadcast-" + userId}, 'hello', 1, 2)
      returning recipients, total_users`;
    expect(row).toEqual({ recipients: 1, total_users: 2 });
  });
});
