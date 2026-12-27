import { afterAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import type { Env } from "@/lib/env";
import { enqueueNotification } from "./outbox";
import {
  fanOutDrawResultNotifications,
  fanOutRefundNotifications,
  fanOutWatchlistAlerts,
} from "./fanout";
import { notificationText, refundNotificationText } from "./i18n";
import { upsertTelegramUser } from "@/lib/users/upsert";
import { runBroadcast } from "./broadcast";
import { makeTestEnv, request, sessionHeaders } from "@/test/routeHarness";

// Persian notification localization (migration 0020): seeding from
// Telegram language_code, explicit choice protection, PUT/GET
// /api/me/language, localized enqueue + set-based fan-outs, broadcast
// untouched. SKIPPED unless TEST_DATABASE_URL points at a disposable,
// migrated (through 0020) test database. Never production. Hermetic:
// unique id range, everything deleted in afterAll.
const url = process.env.TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const tag = `fa-${Math.random().toString(36).slice(2, 10)}`;
const base = 8_500_000_000 + Math.floor(Math.random() * 100_000) * 10_000;
const FA = /[\u0600-\u06FF]/;

suite("fa notifications (Postgres integration)", () => {
  const sql = postgres(url as string, { max: 6 });
  const itemIds: string[] = [];
  const broadcastIds: string[] = [];
  let adminId = "";

  async function seedUser(id: number, language: string | null): Promise<void> {
    await sql`
      insert into users (telegram_id, username, language, age_confirmed_at)
      values (${id}, ${tag + "-" + id}, ${language}, now())
      on conflict (telegram_id) do update set language = excluded.language`;
  }

  async function notesFor(userId: number, type: string) {
    return sql<{ title: string; body: string; status: string }[]>`
      select title, body, status from notifications
      where user_id = ${userId} and type = ${type} order by created_at, id`;
  }

  afterAll(async () => {
    await sql`delete from outbox_events where payload->>'notificationId' in
      (select id::text from notifications where user_id >= ${base} and user_id < ${base + 100_000})`;
    await sql`delete from notifications where user_id >= ${base} and user_id < ${base + 100_000}`;
    if (broadcastIds.length > 0) {
      await sql`delete from outbox_events where payload->>'notificationId' in
        (select id::text from notifications where metadata->>'broadcastId' = any(${broadcastIds}))`;
      await sql`delete from notifications where metadata->>'broadcastId' = any(${broadcastIds})`;
      await sql`delete from admin_audit_log where entity_id = any(${broadcastIds})`;
      await sql`delete from admin_broadcasts where id = any(${broadcastIds})`;
    }
    await sql`delete from watchlist_alerts where user_id >= ${base} and user_id < ${base + 100_000}`;
    await sql`delete from watchlist_items where user_id >= ${base} and user_id < ${base + 100_000}`;
    await sql`delete from tickets where user_id >= ${base} and user_id < ${base + 100_000}`;
    if (itemIds.length > 0) await sql`delete from items where id = any(${itemIds})`;
    await sql`delete from notification_preferences where user_id >= ${base} and user_id < ${base + 100_000}`;
    await sql`delete from users where telegram_id >= ${base} and telegram_id < ${base + 100_000}`;
    if (adminId) await sql`delete from admins where id = ${adminId}`;
    await sql.end();
  });

  it("seeds fa from language_code, never overwrites explicit or seeded", async () => {
    const faUser = base + 1;
    const enUser = base + 2;
    const first = await upsertTelegramUser(
      sql,
      { id: faUser, first_name: "Fa", language_code: "fa-IR" },
      { force: true },
    );
    expect(first?.language).toBe("fa");
    const second = await upsertTelegramUser(
      sql,
      { id: enUser, first_name: "En", language_code: "en" },
      { force: true },
    );
    expect(second?.language).toBe("en");

    // Explicit choice wins over later initData seeding.
    await sql`update users set language = 'en', language_explicit = true where telegram_id = ${faUser}`;
    const afterExplicit = await upsertTelegramUser(
      sql,
      { id: faUser, first_name: "Fa", language_code: "fa" },
      { force: true },
    );
    expect(afterExplicit?.language).toBe("en");

    // Already-seeded value is not flipped by a later different code.
    const seeded = base + 3;
    await upsertTelegramUser(
      sql,
      { id: seeded, first_name: "S", language_code: "fa" },
      { force: true },
    );
    const flipped = await upsertTelegramUser(
      sql,
      { id: seeded, first_name: "S", language_code: "en" },
      { force: true },
    );
    expect(flipped?.language).toBe("fa");
  });

  it("PUT/GET /api/me/language: auth, strict validation, explicit flag", async () => {
    const userId = base + 10;
    await seedUser(userId, null);
    const env = makeTestEnv({ DATABASE_URL: url }) as Env;

    const unauth = await request(env, "/api/me/language", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ language: "fa" }),
    });
    expect(unauth.status).toBe(401);

    const headers = await sessionHeaders(userId, env);
    for (const bad of [
      { language: "de" },
      { language: "FA" },
      { language: 1 },
      {},
      { language: "fa", extra: 1 },
    ]) {
      const res = await request(env, "/api/me/language", {
        method: "PUT",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify(bad),
      });
      expect(res.status).toBe(400);
    }

    const put = await request<{ language: string }>(env, "/api/me/language", {
      method: "PUT",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify({ language: "fa" }),
    });
    expect(put.status).toBe(200);
    expect(put.json.language).toBe("fa");

    const get = await request<{ language: string }>(env, "/api/me/language", { headers });
    expect(get.status).toBe(200);
    expect(get.json.language).toBe("fa");

    const [row] = await sql<{ language: string; language_explicit: boolean }[]>`
      select language, language_explicit from users where telegram_id = ${userId}`;
    expect(row).toEqual({ language: "fa", language_explicit: true });

    const me = await request<{ user: { language: string } }>(env, "/api/auth/me", { headers });
    expect(me.json.user.language).toBe("fa");
  });

  it("enqueueNotification localizes per recipient; muted stays skipped", async () => {
    const faUser = base + 20;
    const enUser = base + 21;
    const mutedFa = base + 22;
    await seedUser(faUser, "fa");
    await seedUser(enUser, null);
    await seedUser(mutedFa, "fa");
    await sql`insert into notification_preferences (user_id, wallet_activity)
      values (${mutedFa}, false)
      on conflict (user_id) do update set wallet_activity = false`;

    for (const userId of [faUser, enUser, mutedFa]) {
      await sql.begin((tx) =>
        enqueueNotification(tx, {
          userId,
          type: "topup_confirmed",
          text: notificationText("topup_confirmed", { amountUsd: 12.5 }),
          metadata: { tag },
        }),
      );
    }
    const [fa] = await notesFor(faUser, "topup_confirmed");
    expect(fa?.title).toMatch(FA);
    expect(fa?.body).toContain("$۱۲٫۵۰");
    expect(fa?.status).toBe("pending");
    const [en] = await notesFor(enUser, "topup_confirmed");
    expect(en).toEqual({
      title: "Top-up confirmed",
      body: "Your wallet was credited $12.50.",
      status: "pending",
    });
    const [muted] = await notesFor(mutedFa, "topup_confirmed");
    expect(muted?.status).toBe("skipped");
    expect(muted?.body).toContain("$۱۲٫۵۰");
  });

  it("draw + refund fan-outs localize per recipient in SQL", async () => {
    const faUser = base + 30;
    const enUser = base + 31;
    await seedUser(faUser, "fa");
    await seedUser(enUser, "en");
    const [item] = await sql<{ id: string }[]>`
      insert into items (title, value_usd, ticket_price_usd, ticket_count, tickets_sold,
                         reroll_threshold, status, ends_at)
      values (${tag + " item"}, 100, 1, 100, 3, 100, 'completed', now())
      returning id`;
    const itemId = item?.id ?? "";
    itemIds.push(itemId);
    await sql`insert into tickets (item_id, user_id, ticket_number)
      values (${itemId}, ${faUser}, 1), (${itemId}, ${faUser}, 2), (${itemId}, ${enUser}, 3)`;

    await sql.begin((tx) =>
      fanOutDrawResultNotifications(tx, {
        itemId,
        excludeUserId: "0",
        type: "draw_completed",
        text: notificationText("draw_completed", { title: tag + " item", ticketNumber: 9 }),
        metadata: { itemId },
      }),
    );
    const [faDraw] = await notesFor(faUser, "draw_completed");
    expect(faDraw?.title).toMatch(FA);
    expect(faDraw?.body).toContain("شمارهٔ ۹");
    const [enDraw] = await notesFor(enUser, "draw_completed");
    expect(enDraw?.body).toContain("Winning ticket: #9.");

    await sql.begin((tx) =>
      fanOutRefundNotifications(tx, {
        itemId,
        text: refundNotificationText(tag + " item"),
        metadata: { itemId },
      }),
    );
    const [faRefund] = await notesFor(faUser, "draw_refunded");
    expect(faRefund?.title).toMatch(FA);
    expect(faRefund?.body).toContain("پول ۲ بلیت");
    const [enRefund] = await notesFor(enUser, "draw_refunded");
    expect(enRefund?.body).toContain("your 1 ticket(s) were refunded in full.");
  });

  it("watchlist alerts localize ending-soon and almost-full", async () => {
    const faUser = base + 40;
    const enUser = base + 41;
    await seedUser(faUser, "fa");
    await seedUser(enUser, "en");
    const [soon] = await sql<{ id: string }[]>`
      insert into items (title, value_usd, ticket_price_usd, ticket_count, tickets_sold,
                         reroll_threshold, status, ends_at)
      values (${tag + " soon"}, 100, 1, 100, 10, 100, 'open', now() + interval '30 minutes')
      returning id`;
    const [full] = await sql<{ id: string }[]>`
      insert into items (title, value_usd, ticket_price_usd, ticket_count, tickets_sold,
                         reroll_threshold, status, ends_at)
      values (${tag + " full"}, 100, 1, 100, 95, 100, 'open', now() + interval '2 days')
      returning id`;
    itemIds.push(soon?.id ?? "", full?.id ?? "");
    await sql`insert into watchlist_items (user_id, item_id)
      values (${faUser}, ${soon?.id ?? ""}), (${enUser}, ${soon?.id ?? ""}),
             (${faUser}, ${full?.id ?? ""}), (${enUser}, ${full?.id ?? ""})
      on conflict do nothing`;

    await fanOutWatchlistAlerts(sql);

    const [faSoon] = await notesFor(faUser, "watchlist_ending_soon");
    expect(faSoon?.title).toMatch(FA);
    expect(faSoon?.body).toContain(tag + " soon");
    const [enSoon] = await notesFor(enUser, "watchlist_ending_soon");
    expect(enSoon?.title).toBe("Ending soon");
    const [faFull] = await notesFor(faUser, "watchlist_almost_full");
    expect(faFull?.body).toContain("۹۵ از ۱۰۰");
    const [enFull] = await notesFor(enUser, "watchlist_almost_full");
    expect(enFull?.body).toContain("(95/100 tickets needed)");
  });

  it("broadcast stays exactly as the admin wrote it for fa users", async () => {
    const faUser = base + 50;
    await seedUser(faUser, "fa");
    await sql`insert into notification_preferences (user_id, marketing)
      values (${faUser}, true)
      on conflict (user_id) do update set marketing = true`;
    const [admin] = await sql<{ id: string }[]>`
      insert into admins (username, email, password_hash, password_salt)
      values (${tag}, ${tag + "@example.test"}, 'x', 'y') returning id`;
    adminId = admin?.id ?? "";

    const result = await runBroadcast(sql, {
      adminId,
      title: `${tag} Big news $5`,
      body: "Admin words stay as written.",
      idempotencyKey: `${tag}-broadcast`,
    });
    if ("error" in result) throw new Error(`unexpected broadcast error: ${JSON.stringify(result)}`);
    broadcastIds.push(result.broadcastId);

    const [note] = await sql<{ title: string; body: string }[]>`
      select title, body from notifications
      where user_id = ${faUser} and metadata->>'broadcastId' = ${result.broadcastId}`;
    expect(note).toEqual({ title: `${tag} Big news $5`, body: "Admin words stay as written." });
  });
});
