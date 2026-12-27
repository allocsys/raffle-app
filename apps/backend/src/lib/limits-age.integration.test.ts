import { afterAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { loadUserLimits } from "@/lib/limits";
import { makeTestEnv, request, sessionHeaders } from "@/test/routeHarness";

const url = process.env.TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;

suite("limit cooling-off and age gate (Postgres integration)", () => {
  const sql = postgres(url as string, { max: 2 });
  const env = makeTestEnv({ DATABASE_URL: url as string });
  const userId = 7_200_000_000 + Math.floor(Math.random() * 1_000_000);
  afterAll(async () => {
    await sql`delete from users where telegram_id = ${userId}`;
    await sql.end({ timeout: 5 });
  });

  const call = async (method: string, path: string, body: unknown) =>
    request(env, path, {
      method,
      body: JSON.stringify(body),
      headers: await sessionHeaders(userId, env),
    });
  const put = (dailyDepositLimitUsd: number | null) =>
    call("PUT", "/api/me/limits", { dailyDepositLimitUsd });
  const live = async () => (await loadUserLimits(sql, userId)).dailyDepositLimitUsd;

  it("applies tightening now and delays loosening by 24h", async () => {
    await sql`insert into users (telegram_id, username) values (${userId}, 'cooloff')`;
    await put(50);
    expect(await live()).toBe(50);
    await put(100);
    expect(await live()).toBe(50);
    await put(null);
    expect(await live()).toBe(50);
    await put(20);
    expect(await live()).toBe(20);
    await put(null);
    await sql`update users set pending_deposit_limit_at = now() - interval '1 second'
      where telegram_id = ${userId}`;
    expect(await live()).toBeNull();
  });

  it("blocks withdrawal until 18+ is confirmed", async () => {
    const withdraw = () =>
      call("POST", "/api/wallet/withdrawals", {
        amountUsd: 10,
        method: "crypto",
        destination: "TXabcdefghijklmnopqrstuvwxyz12345",
      });
    expect((await withdraw()).json).toMatchObject({ error: "age_confirmation_required" });
    await call("PUT", "/api/me/age-confirmation", { confirmed: true });
    expect((await withdraw()).json).toMatchObject({ error: "insufficient_balance" });
  });
});
