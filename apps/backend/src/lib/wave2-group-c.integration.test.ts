// Wave-2 group C integration (items 17/26/29): authenticated route tests
// through the harness, retention deletes, redundant-index drops, outbox
// claim tiebreak index. SKIPPED unless TEST_DATABASE_URL points at a
// disposable, migrated (through 0017) test database. In CI the
// integration job sets REQUIRE_INTEGRATION=1 and fails if these skip.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { runRetention } from "./retention";
import { resetReadinessCache } from "@/api/routes/health";
import {
  TEST_INTERNAL_TOKEN,
  jsonInit,
  makeTestEnv,
  request,
  sessionHeaders,
} from "@/test/routeHarness";

const url = process.env.TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const tag = `wave2c-${Math.random().toString(36).slice(2, 10)}`;
const base = 8_700_000_000 + Math.floor(Math.random() * 100_000) * 10_000;

suite("wave2 group C (Postgres integration)", () => {
  const sql = postgres(url as string, { max: 6 });
  const env = makeTestEnv({ DATABASE_URL: url as string });
  const itemIds: string[] = [];

  async function seedItem(): Promise<string> {
    const [item] = await sql<{ id: string }[]>`
      insert into items (title, value_usd, ticket_price_usd, ticket_count,
                         reroll_threshold, status, ends_at)
      values (${tag + " item"}, 100, 1, 100, 10, 'open', now() + interval '1 day')
      returning id`;
    const id = item?.id ?? "";
    itemIds.push(id);
    return id;
  }

  beforeAll(async () => {
    await sql`insert into users (telegram_id, username)
      values (${base}, ${tag}) on conflict (telegram_id) do nothing`;
  });

  afterAll(async () => {
    await sql`delete from item_views where user_id = ${base}`;
    await sql`delete from notifications where user_id = ${base}`;
    await sql`delete from watchlist_items where user_id = ${base}`;
    await sql`delete from wallet_topup_requests where user_id = ${base}`;
    await sql`delete from outbox_events where payload->>'tag' = ${tag}`;
    await sql`delete from admin_audit_log where entity_id = ${tag}`;
    for (const id of itemIds) await sql`delete from items where id = ${id}`;
    // Delete the fixture user too: a leaked user above the fanout suite's
    // broadcast-resume cursor is picked up by its keyset scan and breaks
    // its exact counts when this suite runs first (CI file order).
    await sql`delete from users where telegram_id = ${base}`;
    await sql.end({ timeout: 5 });
  });

  it("authenticated stars validation: amount required, coercion/unknown/malformed rejected", async () => {
    const headers = await sessionHeaders(base, env);
    const missing = await request(env, "/api/wallet/topup/stars/quote", jsonInit({}, headers));
    expect(missing.status).toBe(400);
    expect(missing.json.error).toBe("invalid_stars_amount");

    const coerced = await request(
      env,
      "/api/wallet/topup/stars/quote",
      jsonInit({ amountStars: "10" }, headers),
    );
    expect(coerced.status).toBe(400);

    const unknown = await request(
      env,
      "/api/wallet/topup",
      jsonInit({ method: "stars", amountStars: 10, surprise: true }, headers),
    );
    expect(unknown.status).toBe(400);

    const malformed = await request(env, "/api/wallet/topup", jsonInit("{nope", headers));
    expect(malformed.status).toBe(400);

    const ok = await request(
      env,
      "/api/wallet/topup/stars/quote",
      jsonInit({ amountStars: 100 }, headers),
    );
    expect(ok.status).toBe(200);
    expect(ok.json.amountStars).toBe(100);
  });

  it("deposit minimum follows platform_settings.min_deposit_usd", async () => {
    const headers = await sessionHeaders(base, env);
    const quote = () =>
      request(env, "/api/wallet/topup/stars/quote", jsonInit({ amountStars: 100 }, headers)); // $1.30
    await sql`update platform_settings set min_deposit_usd = 5 where id = true`;
    try {
      const rejected = await quote();
      expect(rejected.status).toBe(400);
      expect(rejected.json.error).toBe("deposit_below_minimum");
      const manual = await request(
        env,
        "/api/wallet/topup",
        jsonInit({ method: "bank_transfer", amountUsd: 4, receiptReference: tag }, headers),
      );
      expect(manual.json.error).toBe("deposit_below_minimum");
    } finally {
      await sql`update platform_settings set min_deposit_usd = 1 where id = true`;
    }
    expect((await quote()).status).toBe(200);
  });

  it("toman deposit minimum defaults to 100,000 and ignores the rate", async () => {
    const headers = await sessionHeaders(base, env);
    const submit = (amountToman: number) =>
      request(
        env,
        "/api/wallet/topup",
        jsonInit({ method: "irr", amountToman, receiptReference: `${tag}-irr` }, headers),
      );
    const low = await submit(99_999);
    expect(low.status).toBe(400);
    expect(low.json.error).toBe("deposit_below_minimum");
    expect((await submit(100_000)).status).toBe(201);
  });

  it("watchlist add/get round-trip; non-UUID is 400", async () => {
    const headers = await sessionHeaders(base, env);
    const itemId = await seedItem();
    const bad = await request(env, "/api/watchlist/not-a-uuid", { method: "POST", headers });
    expect(bad.status).toBe(400);

    const added = await request(env, `/api/watchlist/${itemId}`, { method: "POST", headers });
    expect(added.status).toBeLessThan(300);
    const list = await request(env, "/api/watchlist", { headers });
    expect(list.status).toBe(200);
    expect(list.json.itemIds).toContain(itemId);
  });

  it("readyz: public minimal, detail only with internal token", async () => {
    resetReadinessCache();
    const pub = await request(env, "/readyz");
    expect(pub.status).toBe(200);
    expect(Object.keys(pub.json).sort()).toEqual(["requestId", "status"]);

    resetReadinessCache();
    const detail = await request(env, "/readyz?detail=1", {
      headers: { "X-Internal-Token": TEST_INTERNAL_TOKEN },
    });
    expect(detail.status).toBe(200);
    expect(detail.json.checks).toMatchObject({ database: "ok" });
    expect(detail.json.outbox).toBeTruthy();
  });

  it("retention deletes only expired terminal rows, in batches", async () => {
    // Sent outbox: one expired (deleted), one fresh (kept), one failed
    // expired (kept: DLQ evidence), one pending expired (kept).
    await sql`
      insert into outbox_events (type, payload, status, sent_at, created_at) values
        ('send_notification', ${sql.json({ tag, n: 1 })}, 'sent', now() - interval '31 days', now() - interval '31 days'),
        ('send_notification', ${sql.json({ tag, n: 2 })}, 'sent', now(), now()),
        ('send_notification', ${sql.json({ tag, n: 3 })}, 'failed', null, now() - interval '90 days'),
        ('send_notification', ${sql.json({ tag, n: 4 })}, 'pending', null, now() - interval '90 days')`;
    // Notifications: read+terminal expired (deleted), unread expired
    // (kept), read but pending delivery (kept).
    await sql`
      insert into notifications (user_id, type, title, body, status, read_at, created_at) values
        (${base}, 'test', 't', 'b', 'sent', now() - interval '91 days', now() - interval '91 days'),
        (${base}, 'test', 't', 'b', 'sent', null, now() - interval '91 days'),
        (${base}, 'test', 't', 'b', 'pending', now() - interval '91 days', now() - interval '91 days')`;
    await sql`
      insert into admin_audit_log (action, entity_type, entity_id, created_at) values
        ('test.old', 'test', ${tag}, now() - interval '366 days'),
        ('test.new', 'test', ${tag}, now())`;
    const itemId = await seedItem();
    await sql`
      insert into item_views (item_id, user_id, viewed_on) values
        (${itemId}, ${base}, (now() - interval '181 days')::date),
        (${itemId}, ${base}, (now())::date)
      on conflict do nothing`;

    const counts = await runRetention(sql, { batchSize: 1, maxBatches: 10 });
    expect(counts.sentOutbox).toBeGreaterThanOrEqual(1);
    expect(counts.readNotifications).toBeGreaterThanOrEqual(1);
    expect(counts.auditLog).toBeGreaterThanOrEqual(1);
    expect(counts.itemViews).toBeGreaterThanOrEqual(1);

    const outbox = await sql<{ n: number; status: string }[]>`
      select (payload->>'n')::int as n, status from outbox_events
      where payload->>'tag' = ${tag} order by n`;
    expect(outbox.map((r) => r.n)).toEqual([2, 3, 4]);
    const notifs = await sql<{ status: string; read_at: Date | null }[]>`
      select status, read_at from notifications where user_id = ${base}`;
    expect(notifs).toHaveLength(2);
    expect(notifs.some((r) => r.read_at === null)).toBe(true);
    expect(notifs.some((r) => r.status === "pending")).toBe(true);
    const audit = await sql<{ action: string }[]>`
      select action from admin_audit_log where entity_id = ${tag}`;
    expect(audit.map((r) => r.action)).toEqual(["test.new"]);
    const views = await sql<{ viewed_on: string }[]>`
      select viewed_on::text as viewed_on from item_views where user_id = ${base}`;
    expect(views).toHaveLength(1);
  });

  it("migration 0017: redundant indexes gone, claim index has id tiebreak, uniques intact", async () => {
    const rows = await sql<{ indexname: string; indexdef: string }[]>`
      select indexname, indexdef from pg_indexes where schemaname = 'public'`;
    const byName = new Map(rows.map((r) => [r.indexname, r.indexdef]));
    for (const dropped of [
      "tickets_item_id_idx",
      "tickets_user_id_idx",
      "wallet_transactions_user_id_idx",
      "wallet_tx_user_created_idx",
      "referrals_referrer_id_idx",
      "wallet_topup_requests_user_id_idx",
      "watchlist_items_user_id_idx",
      "admin_audit_log_created_idx",
      "wallet_topup_pending_idx",
      "withdrawal_pending_idx",
      "kyc_pending_idx",
      "items_feed_idx",
      "items_newest_idx",
      "items_popular_idx",
      "items_price_idx",
    ]) {
      expect(byName.has(dropped), dropped).toBe(false);
    }
    expect(byName.get("outbox_claim_idx")).toContain("created_at, id");
    // Wider replacements + unique/constraint indexes untouched.
    for (const kept of [
      "tickets_item_user_idx",
      "wallet_tx_user_balance_cover_idx",
      "wallet_tx_idempotency_uidx",
      "outbox_dedupe_live_uidx",
      "notifications_unread_idx",
      "outbox_sent_retention_idx",
      "notifications_read_retention_idx",
      "item_views_viewed_on_idx",
    ]) {
      expect(byName.has(kept), kept).toBe(true);
    }
  });
});
