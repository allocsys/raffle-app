import { afterAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { makeTestEnv, request, sessionHeaders } from "@/test/routeHarness";

const url = process.env.TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;

suite("cancel a Stars top-up (Postgres integration)", () => {
  const sql = postgres(url as string, { max: 2 });
  const env = makeTestEnv({ DATABASE_URL: url as string });
  const userId = 7_100_000_000 + Math.floor(Math.random() * 1_000_000);
  afterAll(async () => {
    await sql`delete from wallet_topup_requests where user_id = ${userId}`;
    await sql`delete from users where telegram_id = ${userId}`;
    await sql.end({ timeout: 5 });
  });

  it("expires only the owner's pending request", async () => {
    await sql`insert into users (telegram_id, username) values (${userId}, 'stars-cancel')`;
    const [row] = await sql<{ id: string }[]>`
      insert into wallet_topup_requests (user_id, method, status, requested_amount, provider_ref)
      values (${userId}, 'stars', 'pending', 100, ${`stars_${crypto.randomUUID()}`})
      returning id`;
    const cancel = async (who: number) =>
      request(env, `/api/wallet/topup/stars/${row!.id}/cancel`, {
        method: "POST",
        headers: await sessionHeaders(who, env),
      });
    const status = async () =>
      (await sql`select status from wallet_topup_requests where id = ${row!.id}`)[0]!.status;

    expect((await cancel(userId + 1)).json).toEqual({ cancelled: false });
    expect(await status()).toBe("pending");
    expect((await cancel(userId)).json).toEqual({ cancelled: true });
    expect(await status()).toBe("expired");
    await sql`delete from users where telegram_id = ${userId + 1}`;
  });
});
