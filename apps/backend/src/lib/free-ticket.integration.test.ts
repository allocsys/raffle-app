import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { makeTestEnv, request, jsonInit, sessionHeaders } from "@/test/routeHarness";
import { refundTicketBuyers } from "@/lib/draw/refunds";

const url = process.env.TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;

suite("referral free tickets (Postgres integration)", () => {
  const sql = postgres(url as string, { max: 4 });
  const env = makeTestEnv({ DATABASE_URL: url as string });
  const referrer = 9_100_000_000 + Math.floor(Math.random() * 500_000_000);
  const friends = [1, 2, 3, 4, 5].map((n) => referrer + n);
  const everyone = [referrer, ...friends];
  const itemIds: string[] = [];

  async function makeItem(): Promise<string> {
    const [row] = await sql<{ id: string }[]>`
      insert into items (title, value_usd, ticket_price_usd, margin_pct, ticket_count,
        reroll_threshold, ends_at, draw_seed_hash, draw_seed_secret)
      values ('free ticket test', 50, 1, 0.15, 58, 50, now() + interval '1 day', 'h', 's')
      returning id`;
    itemIds.push(row!.id);
    return row!.id;
  }
  async function buy(userId: number, itemId: string, key: string, extra: object = {}) {
    return request(
      env,
      `/api/items/${itemId}/tickets`,
      jsonInit({ quantity: 1, idempotencyKey: key, ...extra }, await sessionHeaders(userId, env)),
    );
  }
  async function unused(): Promise<number> {
    const [row] = await sql<{ n: string }[]>`select count(*) as n from referral_free_tickets
      where user_id = ${referrer} and used_at is null`;
    return Number(row!.n);
  }
  const refund = (itemId: string) =>
    sql.begin((tx) => refundTicketBuyers(tx, { id: itemId, ticket_price_usd: "1" }));

  beforeAll(async () => {
    for (const id of everyone) {
      await sql`insert into users (telegram_id, age_confirmed_at) values (${id}, now())`;
      await sql`insert into wallet_transactions (user_id, amount_usd, type)
        values (${id}, 10, 'topup_manual')`;
    }
    for (const id of friends) {
      await sql`insert into referrals (referrer_id, referred_id) values (${referrer}, ${id})`;
    }
  });

  afterAll(async () => {
    await sql`delete from notifications where user_id in ${sql(everyone)}`;
    await sql`delete from tickets where user_id in ${sql(everyone)}`;
    await sql`delete from wallet_transactions where user_id in ${sql(everyone)}`;
    await sql`delete from referrals where referrer_id = ${referrer}`;
    await sql`delete from items where id in ${sql(itemIds)}`;
    await sql`delete from users where telegram_id in ${sql(everyone)}`;
    await sql.end({ timeout: 5 });
  });

  it("grants on the fifth buying friend, redeems once, and follows refunds", async () => {
    const friendItem = await makeItem();
    for (const [i, friend] of friends.slice(0, 4).entries()) {
      expect((await buy(friend, friendItem, `friend-key-${referrer}-${i}`)).status).toBe(201);
    }
    expect(await unused()).toBe(0);
    expect((await buy(friends[4]!, friendItem, `friend-key-${referrer}-4`)).status).toBe(201);
    expect(await unused()).toBe(1);

    // A refunded raffle takes back the unused reward.
    await refund(friendItem);
    expect(await unused()).toBe(0);

    const second = await makeItem();
    for (const [i, friend] of friends.entries()) {
      expect((await buy(friend, second, `again-key-${referrer}-${i}`)).status).toBe(201);
    }
    expect(await unused()).toBe(1);

    const target = await makeItem();
    const redeemed = await buy(referrer, target, `redeem-key-${referrer}`, { useFreeTicket: true });
    expect(redeemed.status).toBe(201);
    expect(redeemed.json.totalCostUsd).toBe(0);
    expect(await unused()).toBe(0);
    const replay = await buy(referrer, target, `redeem-key-${referrer}`, { useFreeTicket: true });
    expect(replay.status).toBe(200);
    const again = await buy(referrer, target, `redeem-key2-${referrer}`, { useFreeTicket: true });
    expect(again.status).toBe(409);
    expect(again.json.error).toBe("no_free_ticket");

    // Refunding the raffle it was spent on returns the free ticket, not money.
    await refund(target);
    expect(await unused()).toBe(1);
    const [wallet] = await sql<{ balance: string }[]>`
      select sum(amount_usd) as balance from wallet_transactions where user_id = ${referrer}`;
    expect(Number(wallet!.balance)).toBe(10);
  });
});
