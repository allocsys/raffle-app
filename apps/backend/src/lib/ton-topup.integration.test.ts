import { afterAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { syncTonDeposits } from "@/lib/payments/ton";

const url = process.env.TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;

suite("TON top-up (Postgres integration)", () => {
  const sql = postgres(url as string, { max: 2 });
  const userId = 7_100_000_000 + Math.floor(Math.random() * 1_000_000);
  const comment = `r-${crypto.randomUUID()}`;
  afterAll(async () => {
    await sql`delete from outbox_events where payload->>'notificationId' in
      (select id::text from notifications where user_id = ${userId})`;
    await sql`delete from notifications where user_id = ${userId}`;
    await sql`delete from wallet_transactions where user_id = ${userId}`;
    await sql`delete from wallet_topup_requests where user_id = ${userId}`;
    await sql`delete from users where telegram_id = ${userId}`;
    await sql.end({ timeout: 5 });
  });

  it("credits the received amount at the locked rate exactly once", async () => {
    await sql`insert into users (telegram_id, username) values (${userId}, 'ton-topup')`;
    const [row] = await sql<{ id: string }[]>`
      insert into wallet_topup_requests
        (user_id, method, status, requested_amount, provider_ref, quoted_rate,
         quoted_amount_usd, expires_at)
      values (${userId}, 'ton', 'pending', 1.00, ${comment}, 0.5, 1.00,
              now() + interval '15 minutes')
      returning id`;
    const chain = (async () =>
      Response.json({
        ok: true,
        result: [
          {
            utime: Math.floor(Date.now() / 1000),
            transaction_id: { lt: "1", hash: `hash-${userId}` },
            in_msg: { source: "EQsender", value: "3000000000", message: comment },
            out_msgs: [],
          },
        ],
      })) as unknown as typeof fetch;
    const env = { TON_DEPOSIT_ADDRESS: "EQdeposit" };
    await syncTonDeposits(sql, env, chain);
    await syncTonDeposits(sql, env, chain);
    const ledger = await sql<{ amount_usd: string }[]>`
      select amount_usd from wallet_transactions
      where user_id = ${userId} and type = 'topup_crypto' and reference_id = ${row!.id}`;
    expect(ledger.map((l) => Number(l.amount_usd))).toEqual([1.5]);
  });

  it("credits a second, tiny payment on the same comment without a bonus", async () => {
    const env = { TON_DEPOSIT_ADDRESS: "EQdeposit" };
    const tx = (hash: string, value: string) => ({
      utime: Math.floor(Date.now() / 1000),
      transaction_id: { lt: "2", hash },
      in_msg: { source: "EQsender", value, message: comment },
      out_msgs: [],
    });
    const chain = (async () =>
      Response.json({
        ok: true,
        result: [tx(`tiny-${userId}`, "100000000"), tx(`hash-${userId}`, "3000000000")],
      })) as unknown as typeof fetch;
    await syncTonDeposits(sql, env, chain);
    await syncTonDeposits(sql, env, chain);
    const ledger = await sql<{ amount_usd: string; type: string }[]>`
      select amount_usd, type from wallet_transactions where user_id = ${userId}`;
    const of = (type: string) =>
      ledger.filter((l) => l.type === type).map((l) => Number(l.amount_usd));
    expect(of("topup_crypto").sort()).toEqual([0.05, 1.5]);
    expect(of("first_charge_bonus")).toEqual([0.15]);
  });
});
