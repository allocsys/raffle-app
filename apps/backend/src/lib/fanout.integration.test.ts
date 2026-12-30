import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { Hono } from "hono";
import type { Env } from "@/lib/env";
import { processMessage } from "@/queues/consumer";
import { fanOutDrawResultNotifications, fanOutWatchlistAlerts } from "./fanout";
import { runBroadcast } from "./broadcast";
import { loadAdminStats, loadAdminStatsTimeseries } from "./adminStats";
import { loadDailyUsage, loadLimitsAndUsage } from "./limits";
import { adminControlRoute } from "@/api/routes/adminControl";
import { adminUsersRoute } from "@/api/routes/adminUsers";
import { referralRoute } from "@/api/routes/referral";
import { issueSessionToken } from "@/lib/auth/session";
import { issueAdminToken } from "@/lib/auth/adminJwt";

// Postgres integration tests for wave-1 group B (items 4/5/9/12/13/30):
// set-based draw/refund fan-out past the old 1000 cap, watchlist batch
// claim, chunked/resumable broadcast, single-pass stats, batched limits,
// streamed CSV export. SKIPPED unless TEST_DATABASE_URL points at a
// disposable, migrated (through 0015) test database. Never production.
const url = process.env.TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const tag = `wave1b-${Math.random().toString(36).slice(2, 10)}`;
// Distinct high id ranges per fixture so keyset scans don't pick up other
// suites' users (broadcast resume scans telegram_id > cursor).
const base = 8_000_000_000 + Math.floor(Math.random() * 100_000) * 10_000;

suite("wave1 group B (Postgres integration)", () => {
  const sql = postgres(url as string, { max: 6 });
  const env = {
    DATABASE_URL: url as string,
    BOT_TOKEN: "test",
    ADMIN_JWT_SECRET: "test-secret-for-integration-only",
    MINIAPP_ORIGIN: "",
    ADMIN_ORIGIN: "",
  } as Env;
  let adminId = "";
  const itemIds: string[] = [];
  const broadcastIds: string[] = [];

  async function seedUsers(start: number, count: number): Promise<void> {
    await sql`
      insert into users (telegram_id, username)
      select ${start}::bigint + g, ${tag} || '-' || g from generate_series(0, ${count - 1}) g
      on conflict (telegram_id) do nothing`;
  }

  async function seedItem(overrides: {
    status: string;
    ticketsSold: number;
    ticketCount: number;
    rerollThreshold: number;
    endsAt: Date;
    isPaused?: boolean;
  }): Promise<string> {
    const [item] = await sql<{ id: string }[]>`
      insert into items (title, value_usd, ticket_price_usd, ticket_count, tickets_sold,
                         reroll_threshold, status, ends_at, is_paused)
      values (${tag + " item"}, 100, 1, ${overrides.ticketCount}, ${overrides.ticketsSold},
              ${overrides.rerollThreshold}, ${overrides.status}, ${overrides.endsAt},
              ${overrides.isPaused ?? false})
      returning id`;
    const id = item?.id ?? "";
    itemIds.push(id);
    return id;
  }

  beforeAll(async () => {
    const [admin] = await sql<{ id: string }[]>`
      insert into admins (username, email, password_hash, password_salt)
      values (${tag}, ${tag + "@example.test"}, 'x', 'y') returning id`;
    adminId = admin?.id ?? "";
  });

  afterAll(async () => {
    await sql`delete from outbox_events where payload->>'notificationId' in
      (select id::text from notifications where user_id >= ${base} and user_id < ${base + 100_000})`;
    await sql`delete from notifications where user_id >= ${base} and user_id < ${base + 100_000}`;
    await sql`delete from admin_audit_log where entity_id = any(${broadcastIds}) or admin_id = ${adminId}`;
    await sql`delete from admin_broadcasts where id = any(${broadcastIds})`;
    await sql`delete from referrals where referrer_id >= ${base} and referrer_id < ${base + 100_000}`;
    await sql`delete from watchlist_alerts where user_id >= ${base} and user_id < ${base + 100_000}`;
    await sql`delete from watchlist_items where user_id >= ${base} and user_id < ${base + 100_000}`;
    await sql`delete from wallet_transactions where user_id >= ${base} and user_id < ${base + 100_000}`;
    await sql`delete from wallet_topup_requests where user_id >= ${base} and user_id < ${base + 100_000}`;
    await sql`delete from notification_preferences where user_id >= ${base} and user_id < ${base + 100_000}`;
    await sql`delete from tickets where item_id = any(${itemIds})`;
    await sql`delete from draws where item_id = any(${itemIds})`;
    await sql`delete from items where id = any(${itemIds})`;
    await sql`delete from users where telegram_id >= ${base} and telegram_id < ${base + 100_000}`;
    await sql`delete from admins where id = ${adminId}`;
    await sql.end({ timeout: 5 });
  });

  it("broadcast: chunked fan-out, prefs, exact counts, replay is a no-op (item 9)", async () => {
    const start = base + 50_000;
    await seedUsers(start, 5);
    // user0 marketing on, user1 marketing off, user2..4 no prefs row (default off)
    await sql`insert into notification_preferences (user_id, marketing)
      values (${start}, true), (${start + 1}, false)
      on conflict (user_id) do update set marketing = excluded.marketing`;

    const result = await runBroadcast(sql, {
      adminId,
      title: `${tag} hello`,
      body: "chunked broadcast body",
      idempotencyKey: `${tag}-broadcast-1`,
      chunkSize: 2,
    });
    if ("error" in result) throw new Error(`unexpected rate limit: ${JSON.stringify(result)}`);
    broadcastIds.push(result.broadcastId);
    expect(result.totalUsers).toBeGreaterThanOrEqual(5);
    expect(result.skipped).toBe(result.totalUsers - result.recipients);

    const notes = await sql<{ user_id: string; status: string }[]>`
      select user_id, status from notifications
      where metadata->>'broadcastId' = ${result.broadcastId}
        and user_id >= ${start} and user_id < ${start + 5}
      order by user_id`;
    expect(notes).toHaveLength(5);
    expect(notes[0]?.status).toBe("pending"); // marketing on
    expect(notes.slice(1).every((n) => n.status === "skipped")).toBe(true);

    const jobs = await sql<{ dedupe_key: string; priority: number }[]>`
      select o.dedupe_key, o.priority from outbox_events o
      join notifications n on o.dedupe_key = 'send_notification:' || n.id::text
      where n.metadata->>'broadcastId' = ${result.broadcastId}
        and n.user_id >= ${start} and n.user_id < ${start + 5}`;
    expect(jobs).toHaveLength(1); // only the deliverable user
    expect(jobs[0]?.priority).toBe(30);

    const [row] = await sql<{ fanout_completed_at: Date | null; total_users: number }[]>`
      select fanout_completed_at, total_users from admin_broadcasts where id = ${result.broadcastId}`;
    expect(row?.fanout_completed_at).not.toBeNull();
    expect(row?.total_users).toBe(result.totalUsers);

    const replay = await runBroadcast(sql, {
      adminId,
      title: "different title must be ignored",
      body: "different body",
      idempotencyKey: `${tag}-broadcast-1`,
      chunkSize: 2,
    });
    if ("error" in replay) throw new Error("replay rate-limited");
    expect(replay.idempotentReplay).toBe(true);
    expect(replay.totalUsers).toBe(result.totalUsers);
    expect(replay.recipients).toBe(result.recipients);
    const after = await sql`
      select id from notifications
      where metadata->>'broadcastId' = ${result.broadcastId}
        and user_id >= ${start} and user_id < ${start + 5}`;
    expect(after).toHaveLength(5); // no duplicates
  });

  it("broadcast: incomplete fan-out resumes from cursor without duplicates (item 9)", async () => {
    const start = base + 60_000;
    await seedUsers(start, 4);
    await sql`insert into notification_preferences (user_id, marketing)
      values (${start + 2}, true)
      on conflict (user_id) do update set marketing = true`;
    // Simulate a crashed attempt: row + first user's notification + cursor.
    const [broadcast] = await sql<{ id: string }[]>`
      insert into admin_broadcasts (admin_id, title, body, idempotency_key,
                                    recipients, total_users, fanout_cursor_user_id)
      values (${adminId}, ${tag + " resume"}, 'resume body', ${tag + "-broadcast-2"},
              0, 1, ${start})
      returning id`;
    const broadcastId = broadcast?.id ?? "";
    broadcastIds.push(broadcastId);
    await sql`
      insert into notifications (user_id, type, title, body, metadata, status)
      values (${start}, 'announcement', ${tag + " resume"}, 'resume body',
              jsonb_build_object('broadcastId', ${broadcastId}::text), 'skipped')`;
    // The resume scan is global (telegram_id > cursor), so any other
    // suite's user above the fixture range is legitimately included.
    // Count them up front and assert exact totals relative to that,
    // instead of assuming an otherwise-empty users table (file order
    // differs between local runs and CI).
    const [others] = await sql<{ total: string; deliverable: string }[]>`
      select count(*) as total,
             count(*) filter (where coalesce(p.marketing, false)) as deliverable
      from users u
      left join notification_preferences p on p.user_id = u.telegram_id
      where u.telegram_id > ${start + 3}`;

    const result = await runBroadcast(sql, {
      adminId,
      title: "ignored on resume",
      body: "ignored on resume",
      idempotencyKey: `${tag}-broadcast-2`,
      chunkSize: 2,
    });
    if ("error" in result) throw new Error("resume rate-limited");
    expect(result.resumed).toBe(true);
    expect(result.totalUsers).toBe(4 + Number(others?.total ?? 0));
    // Only user+2 of the fixture has marketing on.
    expect(result.recipients).toBe(1 + Number(others?.deliverable ?? 0));

    const notes = await sql<{ user_id: string; title: string; status: string }[]>`
      select user_id, title, status from notifications
      where metadata->>'broadcastId' = ${broadcastId}
        and user_id >= ${start} and user_id < ${start + 4}
      order by user_id`;
    expect(notes).toHaveLength(4); // first user not duplicated
    expect(notes.every((n) => n.title === `${tag} resume`)).toBe(true);
    expect(notes[2]?.status).toBe("pending");
  });

  it("draw fan-out: >1000 participants, muted skipped, dedupe+priority (item 4)", async () => {
    const start = base;
    const count = 1005;
    await seedUsers(start, count);
    await sql`insert into notification_preferences (user_id, draw_results)
      values (${start}, false)
      on conflict (user_id) do update set draw_results = false`;
    const itemId = await seedItem({
      status: "sold_out",
      ticketsSold: count,
      ticketCount: count,
      rerollThreshold: 900,
      endsAt: new Date(Date.now() - 60_000),
    });
    await sql`
      insert into tickets (item_id, user_id, ticket_number)
      select ${itemId}, ${start}::bigint + g, g + 1 from generate_series(0, ${count - 1}) g`;

    await processMessage({ type: "execute_draw", itemId }, env);

    const notes = await sql<{ type: string; status: string; n: string }[]>`
      select type, status, count(*) as n from notifications
      where metadata->>'itemId' = ${itemId} group by type, status`;
    const total = notes.reduce((sum, r) => sum + Number(r.n), 0);
    expect(total).toBe(count * 2); // E3 start push to all holders + winner/losers result
    expect(notes.filter((r) => r.type === "draw_won").reduce((s, r) => s + Number(r.n), 0)).toBe(1);
    expect(
      notes.filter((r) => r.type === "draw_completed").reduce((s, r) => s + Number(r.n), 0),
    ).toBe(count - 1);

    const mutedRows = await sql<{ status: string }[]>`
      select status from notifications
      where metadata->>'itemId' = ${itemId} and user_id = ${start}`;
    expect(mutedRows.length).toBeGreaterThan(0);
    expect(mutedRows.every((r) => r.status === "skipped")).toBe(true);

    const jobs = await sql<{ priority: number; n: string }[]>`
      select o.priority, count(*) as n from outbox_events o
      join notifications n on o.dedupe_key = 'send_notification:' || n.id::text
      where n.metadata->>'itemId' = ${itemId} group by o.priority`;
    const pending = notes
      .filter((r) => r.status === "pending")
      .reduce((s, r) => s + Number(r.n), 0);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.priority).toBe(15); // E3 draw lane
    expect(Number(jobs[0]?.n)).toBe(pending); // skipped get no job

    const [payout] = await sql<{ n: string }[]>`
      select count(*) as n from wallet_transactions
      where reference_id = ${itemId} and type = 'payout'`;
    expect(Number(payout?.n)).toBe(1);
  });

  it("refund fan-out: >1000 buyers, per-buyer body, ledger exact (item 4)", async () => {
    const start = base + 10_000;
    const count = 1005;
    await seedUsers(start, count);
    await sql`insert into notification_preferences (user_id, draw_results)
      values (${start + 1}, false)
      on conflict (user_id) do update set draw_results = false`;
    const itemId = await seedItem({
      status: "drawing",
      ticketsSold: count + 1, // one buyer holds 2 tickets
      ticketCount: 5000,
      rerollThreshold: 4000,
      endsAt: new Date(Date.now() - 60_000),
    });
    await sql`
      insert into tickets (item_id, user_id, ticket_number)
      select ${itemId}, ${start}::bigint + g, g + 1 from generate_series(0, ${count - 1}) g`;
    await sql`insert into tickets (item_id, user_id, ticket_number)
      values (${itemId}, ${start}, ${count + 1})`;

    await processMessage({ type: "execute_draw", itemId }, env);

    const notes = await sql<{ status: string; n: string }[]>`
      select status, count(*) as n from notifications
      where metadata->>'itemId' = ${itemId} and type = 'draw_refunded' group by status`;
    expect(notes.reduce((s, r) => s + Number(r.n), 0)).toBe(count);
    const [twoTicket] = await sql<{ body: string }[]>`
      select body from notifications
      where metadata->>'itemId' = ${itemId} and user_id = ${start}`;
    expect(twoTicket?.body).toContain("your 2 ticket(s) were refunded in full");
    const [muted] = await sql<{ status: string }[]>`
      select status from notifications
      where metadata->>'itemId' = ${itemId} and user_id = ${start + 1}`;
    expect(muted?.status).toBe("skipped");

    const [refunds] = await sql<{ n: string; total: string }[]>`
      select count(*) as n, coalesce(sum(amount_usd), 0) as total
      from wallet_transactions where reference_id = ${itemId} and type = 'refund'`;
    expect(Number(refunds?.n)).toBe(count);
    expect(Number(refunds?.total)).toBe(count + 1); // $1 per ticket
  });

  it("fan-out chunk loop advances by keyset (item 4)", async () => {
    const start = base + 20_000;
    await seedUsers(start, 5);
    const itemId = await seedItem({
      status: "completed",
      ticketsSold: 5,
      ticketCount: 5,
      rerollThreshold: 5,
      endsAt: new Date(Date.now() - 60_000),
    });
    await sql`
      insert into tickets (item_id, user_id, ticket_number)
      select ${itemId}, ${start}::bigint + g, g + 1 from generate_series(0, 4) g`;
    const inserted = await sql.begin((tx) =>
      fanOutDrawResultNotifications(tx, {
        itemId,
        excludeUserId: String(start),
        type: "draw_completed",
        text: {
          en: { title: "Draw completed", body: "chunk test" },
          fa: { title: "Draw completed", body: "chunk test" },
        },
        metadata: { itemId },
        chunkSize: 2,
      }),
    );
    expect(inserted).toBe(4);
    const notes = await sql`
      select user_id from notifications where metadata->>'itemId' = ${itemId}`;
    expect(notes).toHaveLength(4);
  });

  it("watchlist alerts: batch claim, anti-join, prefs, once only (item 5)", async () => {
    const start = base + 30_000;
    await seedUsers(start, 3);
    await sql`insert into notification_preferences (user_id, draw_results)
      values (${start + 2}, false)
      on conflict (user_id) do update set draw_results = false`;
    const now = new Date();
    const endingSoon = await seedItem({
      status: "open",
      ticketsSold: 0,
      ticketCount: 200,
      rerollThreshold: 100,
      endsAt: new Date(now.getTime() + 30 * 60_000),
    });
    const almostFull = await seedItem({
      status: "open",
      ticketsSold: 95,
      ticketCount: 200,
      rerollThreshold: 100,
      endsAt: new Date(now.getTime() + 2 * 24 * 3600_000),
    });
    const both = await seedItem({
      status: "open",
      ticketsSold: 95,
      ticketCount: 200,
      rerollThreshold: 100,
      endsAt: new Date(now.getTime() + 30 * 60_000),
    });
    const paused = await seedItem({
      status: "open",
      ticketsSold: 0,
      ticketCount: 200,
      rerollThreshold: 100,
      endsAt: new Date(now.getTime() + 30 * 60_000),
      isPaused: true,
    });
    for (const itemId of [endingSoon, almostFull, both, paused]) {
      await sql`insert into watchlist_items (user_id, item_id)
        select ${start}::bigint + g, ${itemId} from generate_series(0, 2) g
        on conflict do nothing`;
    }
    // user0 already alerted for endingSoon: anti-join must skip it.
    await sql`insert into watchlist_alerts (user_id, item_id, kind)
      values (${start}, ${endingSoon}, 'ending_soon') on conflict do nothing`;

    const claimed = await fanOutWatchlistAlerts(sql, now, { chunkSize: 2 });
    // ending_soon: endingSoon(user1,user2) + both(3 users) = 5
    // almost_full: almostFull(3) + both(3) = 6; paused: 0
    expect(claimed).toBe(11);

    const notes = await sql<{ user_id: string; type: string; status: string; body: string }[]>`
      select user_id, type, status, body from notifications
      where user_id >= ${start} and user_id < ${start + 3} and type like 'watchlist_%'`;
    expect(notes).toHaveLength(11);
    expect(
      notes.filter((n) => n.user_id === String(start + 2)).every((n) => n.status === "skipped"),
    ).toBe(true);
    expect(notes.some((n) => n.body.includes("almost full (95/100 tickets needed)"))).toBe(true);
    expect(notes.some((n) => n.body.includes("ends within the hour"))).toBe(true);

    const jobs = await sql<{ priority: number; n: string }[]>`
      select o.priority, count(*) as n from outbox_events o
      join notifications n on o.dedupe_key = 'send_notification:' || n.id::text
      where n.user_id >= ${start} and n.user_id < ${start + 3}
        and n.type like 'watchlist_%' group by o.priority`;
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.priority).toBe(30);

    const again = await fanOutWatchlistAlerts(sql, now, { chunkSize: 2 });
    expect(again).toBe(0);
    const after = await sql`
      select id from notifications
      where user_id >= ${start} and user_id < ${start + 3} and type like 'watchlist_%'`;
    expect(after).toHaveLength(11);
  });

  it("stats + timeseries single-pass queries return seeded figures (item 12)", async () => {
    const stats = await loadAdminStats(sql);
    expect(stats.totalUsers).toBeGreaterThanOrEqual(2000);
    expect(stats.totalItems).toBeGreaterThanOrEqual(itemIds.length);
    expect(stats.walletLiabilityUsd).toBeTypeOf("number");
    const series = await loadAdminStatsTimeseries(sql, 7);
    expect(series).toHaveLength(7);
    expect(series[6]?.date).toBe(new Date().toISOString().slice(0, 10));
    expect(series[6]?.newUsers).toBeGreaterThanOrEqual(2000);
  });

  it("daily limits: batched usage + limits in one query (item 30)", async () => {
    const userId = base + 40_000;
    await seedUsers(userId, 1);
    await sql`update users set daily_deposit_limit_usd = 100,
      daily_ticket_spend_limit_usd = 50 where telegram_id = ${userId}`;
    await sql`
      insert into wallet_topup_requests (user_id, method, status, requested_amount, manual_method)
      values (${userId}, 'manual', 'pending', 30, 'bank_transfer')`;
    await sql`
      insert into wallet_transactions (user_id, amount_usd, type)
      values (${userId}, -12, 'ticket_purchase'), (${userId}, 2, 'refund')`;

    const usage = await loadDailyUsage(sql, userId);
    expect(usage.depositUsedTodayUsd).toBe(30);
    expect(usage.ticketSpendUsedTodayUsd).toBe(10);

    const combined = await loadLimitsAndUsage(sql, userId);
    expect(combined.limits).toEqual({
      dailyDepositLimitUsd: 100,
      dailyTicketSpendLimitUsd: 50,
    });
    expect(combined.usage.depositUsedTodayUsd).toBe(30);
    expect(combined.usage.ticketSpendUsedTodayUsd).toBe(10);
  });

  it("CSV export streams with audit + headers (item 12)", async () => {
    const app = new Hono<{ Bindings: Env }>();
    app.route("/api/admin", adminControlRoute);
    const token = await issueAdminToken(
      { id: adminId, username: tag, email: null },
      env.ADMIN_JWT_SECRET,
    );
    const res = await app.request(
      "/api/admin/export/users.csv",
      { headers: { Authorization: `Bearer ${token}` } },
      env,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/csv");
    expect(res.headers.get("x-export-row-cap")).toBe("10000");
    const text = await res.text();
    const lines = text.trimEnd().split("\r\n");
    expect(lines[0]).toContain("telegram_id,username,first_name");
    expect(lines.length).toBeGreaterThan(1000); // seeded users included
    expect(text).toContain(String(base));
    const audits = await sql`
      select id from admin_audit_log
      where admin_id = ${adminId} and action = 'admin.export' and entity_id = 'users'`;
    expect(audits.length).toBeGreaterThanOrEqual(1);
  });

  it("referral rank + leaderboard cache shape (item 12)", async () => {
    const start = base + 70_000;
    await seedUsers(start, 12);
    // A=start (3 referred), B=start+1 (5 referred, ahead), C=start+2 (1 referred)
    await sql`update users set referral_code = ${tag} || '-' || (telegram_id - ${start}::bigint),
      first_name = 'Player' || (telegram_id - ${start}::bigint)
      where telegram_id in (${start}, ${start + 1}, ${start + 2})`;
    const referred: [number, number][] = [
      [start, start + 3],
      [start, start + 4],
      [start, start + 5],
      [start + 1, start + 6],
      [start + 1, start + 7],
      [start + 1, start + 8],
      [start + 1, start + 9],
      [start + 1, start + 10],
      [start + 2, start + 11],
    ];
    for (const [referrer, user] of referred) {
      await sql`insert into referrals (referrer_id, referred_id) values (${referrer}, ${user})
        on conflict do nothing`;
    }
    await sql`insert into wallet_transactions (user_id, amount_usd, type)
      values (${start}, 7, 'referral_bonus'), (${start + 3}, 20, 'topup_manual')`;

    const app = new Hono<{ Bindings: Env }>();
    app.route("/api/referral", referralRoute);
    const { token } = await issueSessionToken({ id: start, first_name: "Player0" }, env.BOT_TOKEN);
    const headers = { Authorization: `Bearer ${token}` };
    const mine = await app.request("/api/referral", { headers }, env);
    expect(mine.status).toBe(200);
    const mineBody = (await mine.json()) as Record<string, unknown>;
    expect(mineBody.referredCount).toBe(3);
    expect(mineBody.rank).toBe(2);
    expect(mineBody.earnedUsd).toBe(7);
    expect(mineBody.activeReferredCount).toBe(1);

    const board = await app.request("/api/referral/leaderboard?limit=2", { headers }, env);
    expect(board.status).toBe(200);
    const boardBody = (await board.json()) as {
      leaderboard: { rank: number; referredCount: number; isMe: boolean }[];
    };
    expect(boardBody.leaderboard).toHaveLength(2);
    expect(boardBody.leaderboard[0]).toMatchObject({ rank: 1, referredCount: 5, isMe: false });
    expect(boardBody.leaderboard[1]).toMatchObject({ rank: 2, referredCount: 3, isMe: true });
  });

  it("admin users list/detail lateral aggregates (item 13)", async () => {
    const app = new Hono<{ Bindings: Env }>();
    app.route("/api/admin/users", adminUsersRoute);
    const token = await issueAdminToken(
      { id: adminId, username: tag, email: null },
      env.ADMIN_JWT_SECRET,
    );
    const headers = { Authorization: `Bearer ${token}` };
    const list = await app.request(
      `/api/admin/users?q=${encodeURIComponent(tag)}&limit=5`,
      { headers },
      env,
    );
    expect(list.status).toBe(200);
    const listBody = (await list.json()) as { users: { telegramId: string; balanceUsd: number }[] };
    expect(listBody.users.length).toBeGreaterThan(0);
    expect(listBody.users[0]?.balanceUsd).toBeTypeOf("number");

    const limitsUser = base + 40_000;
    const detail = await app.request(`/api/admin/users/${limitsUser}`, { headers }, env);
    expect(detail.status).toBe(200);
    const detailBody = (await detail.json()) as {
      user: { balanceUsd: number; pendingTopups: number; ticketSpendUsd: number };
    };
    expect(detailBody.user.balanceUsd).toBe(-10); // -12 purchase + 2 refund, ledger-derived
    expect(detailBody.user.pendingTopups).toBe(1);
    expect(detailBody.user.ticketSpendUsd).toBe(12);
  });
});
