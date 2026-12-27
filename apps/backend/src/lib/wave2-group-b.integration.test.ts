import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { Hono } from "hono";
import type { Env } from "@/lib/env";
import { fetchActivity } from "@/api/routes/activity";
import { itemsRoute } from "@/api/routes/items";
import { watchlistRoute, MAX_WATCHLIST_PER_USER } from "@/api/routes/watchlist";
import { claimPastDeadlineItems, processMessage } from "@/queues/consumer";
import { decodeCursor } from "./pagination";
import { issueSessionToken } from "@/lib/auth/session";

// Wave-2 group B integration (items 22/23/24/25): explicit column lists
// execute, same-millisecond keyset paging, watchlist cap, stale
// notification skip, paused-item deadline claim, insert-first view
// counter, rial settings FOR SHARE. SKIPPED unless TEST_DATABASE_URL
// points at a disposable, migrated (through 0016) test database.
const url = process.env.TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const tag = `wave2b-${Math.random().toString(36).slice(2, 10)}`;
const base = 8_500_000_000 + Math.floor(Math.random() * 100_000) * 10_000;

suite("wave2 group B (Postgres integration)", () => {
  const sql = postgres(url as string, { max: 8 });
  const env = {
    DATABASE_URL: url as string,
    BOT_TOKEN: "test-bot-token",
    ADMIN_JWT_SECRET: "test-secret",
    MINIAPP_ORIGIN: "",
    ADMIN_ORIGIN: "",
  } as Env;
  const itemIds: string[] = [];

  async function seedUser(id: number): Promise<void> {
    await sql`insert into users (telegram_id, username)
      values (${id}, ${tag + "-" + id}) on conflict (telegram_id) do nothing`;
  }
  async function seedItem(
    overrides: Partial<{
      status: string;
      isPaused: boolean;
      endsAt: Date;
    }> = {},
  ): Promise<string> {
    const [item] = await sql<{ id: string }[]>`
      insert into items (title, value_usd, ticket_price_usd, ticket_count,
                         tickets_sold, reroll_threshold, status, ends_at, is_paused)
      values (${tag + " item"}, 100, 1, 100, 0, 10,
              ${overrides.status ?? "open"},
              ${overrides.endsAt ?? new Date(Date.now() + 3600_000)},
              ${overrides.isPaused ?? false})
      returning id`;
    const id = item?.id ?? "";
    itemIds.push(id);
    return id;
  }
  async function session(id: number): Promise<string> {
    const { token } = await issueSessionToken({ id, first_name: "T" } as never, env.BOT_TOKEN);
    return `Bearer ${token}`;
  }

  beforeAll(async () => {
    await seedUser(base);
    await seedUser(base + 1);
  });

  afterAll(async () => {
    await sql`delete from outbox_events where payload->>'itemId' = any(${itemIds})`;
    await sql`delete from notifications where user_id >= ${base} and user_id < ${base + 1000}`;
    await sql`delete from watchlist_items where user_id >= ${base} and user_id < ${base + 1000}`;
    await sql`delete from wallet_transactions where user_id >= ${base} and user_id < ${base + 1000}`;
    await sql`delete from item_views where item_id = any(${itemIds})`;
    await sql`delete from items where id = any(${itemIds})`;
    await sql`delete from users where telegram_id >= ${base} and telegram_id < ${base + 1000}`;
    await sql.end({ timeout: 5 });
  });

  it("same-millisecond rows page with no skip/dupe (item 23; column lists execute, item 22)", async () => {
    const userId = base;
    // Five rows inside ONE millisecond, differing only in microseconds
    // (two share the exact microsecond: id tiebreaker decides).
    const stamps = [
      "2026-01-01T00:00:00.123900Z",
      "2026-01-01T00:00:00.123700Z",
      "2026-01-01T00:00:00.123500Z",
      "2026-01-01T00:00:00.123500Z",
      "2026-01-01T00:00:00.123100Z",
    ];
    const ids: string[] = [];
    for (const ts of stamps) {
      const [row] = await sql<{ id: string }[]>`
        insert into wallet_transactions (user_id, amount_usd, type, created_at)
        values (${userId}, 1, 'referral_bonus', ${ts}::timestamptz) returning id`;
      ids.push(row?.id ?? "");
    }
    const seen: string[] = [];
    let cursor: unknown[] | null = null;
    for (let guard = 0; guard < 10; guard++) {
      const { rows, nextCursor } = await fetchActivity(sql as never, userId, {
        type: null,
        direction: null,
        from: null,
        to: null,
        limit: 2,
        cursor,
      });
      seen.push(...rows.map((r) => r.id));
      if (!nextCursor) break;
      cursor = decodeCursor(nextCursor) ?? null;
      expect(cursor).not.toBeNull();
    }
    expect(seen.sort()).toEqual([...ids].sort()); // every row exactly once
    expect(new Set(seen).size).toBe(ids.length);
  });

  it("view counter: concurrent same-user views count once, no item lock (item 25)", async () => {
    const itemId = await seedItem();
    const app = new Hono<{ Bindings: Env }>();
    app.route("/api/items", itemsRoute);
    const auth = await session(base);
    const view = () =>
      app.request(
        `/api/items/${itemId}/view`,
        { method: "POST", headers: { Authorization: auth } },
        env,
      );
    const responses = await Promise.all([view(), view(), view()]);
    const bodies = (await Promise.all(responses.map((r) => r.json()))) as {
      viewCount: number;
      counted: boolean;
    }[];
    expect(bodies.filter((b) => b.counted)).toHaveLength(1);
    const [item] = await sql<{ view_count: string }[]>`
      select view_count from items where id = ${itemId}`;
    expect(Number(item?.view_count)).toBe(1);
    const missing = await app.request(
      "/api/items/00000000-0000-4000-8000-000000000099/view",
      { method: "POST", headers: { Authorization: auth } },
      env,
    );
    expect(missing.status).toBe(404);
  });

  it("rial settings row: FOR SHARE shares among readers, blocks admin update (item 25)", async () => {
    await sql`insert into platform_settings (id, usd_to_toman_rate) values (true, 50000)
      on conflict (id) do nothing`;
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const shareTx = sql.begin(async (tx) => {
      await tx`select usd_to_toman_rate from platform_settings where id = true for share`;
      await gate;
    });
    // A second share reader proceeds immediately (no serialization).
    const second = await Promise.race([
      sql.begin(async (tx) => {
        await tx`select usd_to_toman_rate from platform_settings where id = true for share`;
        return "shared";
      }),
      new Promise((r) => setTimeout(() => r("blocked"), 2000)),
    ]);
    expect(second).toBe("shared");
    // An admin UPDATE blocks until the share holder commits.
    const update = sql`update platform_settings set updated_at = now() where id = true`.then(
      () => "updated",
    );
    const early = await Promise.race([
      update,
      new Promise((r) => setTimeout(() => r("waiting"), 300)),
    ]);
    expect(early).toBe("waiting");
    release();
    await shareTx;
    await expect(update).resolves.toBe("updated");
  });

  it("stale notification is skipped, never sent (item 24)", async () => {
    const [n] = await sql<{ id: string }[]>`
      insert into notifications (user_id, type, title, body, metadata, status,
                                 created_at, expires_at)
      values (${base}, 'announcement', 'old', 'stale broadcast', '{}', 'pending',
              now() - interval '2 days', now() - interval '1 day')
      returning id`;
    // Fake bot token: a Telegram call would fail loudly; a stale skip returns clean.
    await processMessage({ type: "send_notification", notificationId: n?.id ?? "" }, env);
    const [after] = await sql<{ status: string }[]>`
      select status from notifications where id = ${n?.id ?? ""}`;
    expect(after?.status).toBe("skipped");
  });

  it("paused open item past deadline is claimed for draw (item 24)", async () => {
    const itemId = await seedItem({
      isPaused: true,
      endsAt: new Date(Date.now() - 60_000),
    });
    const claimed = await sql.begin((tx) => claimPastDeadlineItems(tx));
    expect(claimed).toContain(itemId);
    const [item] = await sql<{ status: string }[]>`
      select status from items where id = ${itemId}`;
    expect(item?.status).toBe("drawing");
  });

  it("watchlist cap: new add at cap is 400 watchlist_full, re-add idempotent (item 23)", async () => {
    const userId = base + 1;
    const app = new Hono<{ Bindings: Env }>();
    app.route("/api/watchlist", watchlistRoute);
    const auth = await session(userId);
    const ids: string[] = [];
    for (let i = 0; i < MAX_WATCHLIST_PER_USER; i++) ids.push(await seedItem());
    await sql`insert into watchlist_items (user_id, item_id)
      select ${userId}, unnest(${ids}::uuid[])`;
    const extra = await seedItem();
    const full = await app.request(
      `/api/watchlist/${extra}`,
      {
        method: "POST",
        headers: { Authorization: auth },
      },
      env,
    );
    expect(full.status).toBe(400);
    expect(((await full.json()) as { error: string }).error).toBe("watchlist_full");
    const readd = await app.request(
      `/api/watchlist/${ids[0]}`,
      {
        method: "POST",
        headers: { Authorization: auth },
      },
      env,
    );
    expect(readd.status).toBe(200);
    const list = await app.request(
      "/api/watchlist",
      {
        headers: { Authorization: auth },
      },
      env,
    );
    const body = (await list.json()) as { itemIds: string[]; nextCursor: string | null };
    expect(body.itemIds).toHaveLength(MAX_WATCHLIST_PER_USER);
    expect(body.nextCursor).toBeNull();
  });
});
