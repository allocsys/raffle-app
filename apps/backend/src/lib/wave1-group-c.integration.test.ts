// Postgres integration tests for wave-1 group C (items 6, 10, 11, 14):
// persisted rate limiter, migration-0015 group-C indexes (existence +
// EXPLAIN picks them with seqscan off), pool timeout settings.
// SKIPPED unless TEST_DATABASE_URL points at a disposable, migrated
// (through 0015) test database. Never production.
import { afterAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import type { Env } from "@/lib/env";
import { checkPersistedRateLimit, rateLimitKeyHash } from "./auth/rateLimit";
import { createDbClient } from "./db/client";

const url = process.env.TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const tag = `wave1c-${Math.random().toString(36).slice(2, 10)}`;

suite("wave1 group C (Postgres integration)", () => {
  const sql = postgres(url as string, { max: 4 });
  afterAll(async () => {
    await sql`delete from rate_limit_hits where scope like ${tag + "%"}`;
    await sql.end({ timeout: 5 });
  });

  it("persisted limiter allows to the cap, blocks with Retry-After, keys hashed", async () => {
    const scope = `${tag}-login`;
    const key = `${scope}:203.0.113.9`;
    const budget = { scope, key, maxHits: 2, windowMs: 60_000 };
    expect((await checkPersistedRateLimit(sql, budget)).allowed).toBe(true);
    expect((await checkPersistedRateLimit(sql, budget)).allowed).toBe(true);
    const blocked = await checkPersistedRateLimit(sql, budget);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
    expect(blocked.retryAfterSeconds).toBeLessThanOrEqual(60);
    // A different client IP has its own budget.
    expect(
      (await checkPersistedRateLimit(sql, { ...budget, key: `${scope}:203.0.113.10` })).allowed,
    ).toBe(true);
    // Raw IP never stored.
    const rows = await sql<{ key_hash: string }[]>`
      select key_hash from rate_limit_hits where scope = ${scope}
    `;
    expect(rows.length).toBe(3);
    expect(rows.every((r) => /^[0-9a-f]{64}$/.test(r.key_hash))).toBe(true);
    expect(rows.map((r) => r.key_hash)).toContain(rateLimitKeyHash(scope, key));
  });

  it("group-C indexes exist (trigram only when pg_trgm is available)", async () => {
    const rows = await sql<{ indexname: string }[]>`
      select indexname from pg_indexes where schemaname = 'public'
    `;
    const names = new Set(rows.map((r) => r.indexname));
    for (const expected of [
      "rate_limit_hits_scope_key_idx",
      "rate_limit_hits_hit_at_idx",
      "withdrawal_user_created_idx",
      "kyc_user_created_idx",
      "items_open_ends_idx",
      "items_stranded_idx",
      "items_feed_rank_ends_idx",
      "items_feed_rank_newest_idx",
      "items_feed_rank_popular_idx",
      "items_feed_rank_price_asc_idx",
      "items_feed_rank_price_desc_idx",
      "outbox_draw_item_idx",
      "notifications_pending_idx",
      "draws_winners_idx",
      "wallet_topup_status_created_idx",
      "withdrawal_status_created_idx",
      "kyc_status_created_idx",
      "items_admin_list_idx",
      // group B indexes group C must not recreate/regress
      "watchlist_items_item_user_idx",
      "wallet_tx_user_balance_cover_idx",
    ]) {
      expect(names.has(expected), expected).toBe(true);
    }
    const [ext] = await sql<{ ok: boolean }[]>`
      select exists (select 1 from pg_extension where extname = 'pg_trgm') as ok
    `;
    if (ext?.ok) {
      for (const expected of [
        "items_title_trgm_idx",
        "items_description_trgm_idx",
        "items_category_trgm_idx",
      ]) {
        expect(names.has(expected), expected).toBe(true);
      }
    }
  });

  it("EXPLAIN picks the new indexes for their target queries", async () => {
    const plans = await sql.begin(async (tx) => {
      await tx`set local enable_seqscan = off`;
      // Also forbid an explicit Sort node: on a near-empty table the
      // planner's index choice is cost noise and differs by PG version
      // (17 picks items_category_idx + Sort for the feed query, 19 picks
      // items_feed_rank_ends_idx). The property under test is that each
      // index provides its query's order/predicate, so force the planner
      // to satisfy ORDER BY from an index.
      await tx`set local enable_sort = off`;
      const explain = async (query: ReturnType<typeof tx>) => {
        const rows = await tx<{ "QUERY PLAN": string }[]>`explain (costs off) ${query}`;
        return rows.map((r) => r["QUERY PLAN"]).join("\n");
      };
      return {
        withdrawals: await explain(tx`
          select * from withdrawal_requests where user_id = 1
          order by created_at desc, id desc limit 51`),
        feed: await explain(tx`
          select * from items
          where status = 'open' and is_paused = false and ends_at > now()
          order by (case when is_featured then 0 else 1 end), ends_at asc, id asc
          limit 21`),
        outbox: await explain(tx`
          select count(*) from outbox_events
          where status = 'failed' and type = 'execute_draw'
            and payload->>'itemId' = '00000000-0000-0000-0000-000000000000'`),
        pending: await explain(tx`
          select count(*) from notifications where status = 'pending'`),
        winners: await explain(tx`
          select * from draws where status = 'completed'
          order by completed_at desc nulls last, id desc limit 21`),
        adminQueue: await explain(tx`
          select * from kyc_submissions where status = 'approved'
          order by created_at desc, id desc limit 50`),
      };
    });
    expect(plans.withdrawals).toContain("withdrawal_user_created_idx");
    expect(plans.feed).toContain("items_feed_rank_ends_idx");
    expect(plans.outbox).toContain("outbox_draw_item_idx");
    // 0016 added notifications_pending_expires_idx (also partial on
    // status='pending'); either pending index satisfies the scan.
    expect(plans.pending).toMatch(/notifications_pending(_expires)?_idx/);
    expect(plans.winners).toContain("draws_winners_idx");
    expect(plans.adminQueue).toContain("kyc_status_created_idx");
  });

  it("pool applies statement/lock/idle-in-transaction timeouts (item 10)", async () => {
    const env = {
      DATABASE_URL: url,
      BOT_TOKEN: "test",
      ADMIN_JWT_SECRET: "test",
      MINIAPP_ORIGIN: "",
      ADMIN_ORIGIN: "",
    } as Env;
    const pool = createDbClient(env);
    const rows = await pool<{ name: string; setting: string }[]>`
      select name, setting from pg_settings
      where name in ('statement_timeout', 'lock_timeout',
                     'idle_in_transaction_session_timeout')
    `;
    const byName = Object.fromEntries(rows.map((r) => [r.name, r.setting]));
    // pg_settings reports these in milliseconds.
    expect(byName.statement_timeout).toBe("30000");
    expect(byName.lock_timeout).toBe("5000");
    expect(byName.idle_in_transaction_session_timeout).toBe("30000");
  });
});
