import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { loadWithdrawableBalance } from "@/lib/withdrawable";

const url = process.env.TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;

suite("withdrawable balance (Postgres integration)", () => {
  const sql = postgres(url as string, { max: 2 });
  const userId = 8_000_000_000 + Math.floor(Math.random() * 1_000_000);
  const add = (amount: number, type: string) =>
    sql`insert into wallet_transactions (user_id, amount_usd, type, reference_id)
        values (${userId}, ${amount}, ${type}, ${crypto.randomUUID()})`;
  const withdrawable = async () => Number(await loadWithdrawableBalance(sql, userId));

  beforeAll(async () => {
    await sql`insert into users (telegram_id, username) values (${userId}, 'withdrawable-test')`;
  });
  afterAll(async () => {
    await sql`delete from wallet_transactions where user_id = ${userId}`;
    await sql`delete from users where telegram_id = ${userId}`;
    await sql.end({ timeout: 5 });
  });

  it("locks bonus credit until the same amount is spent on tickets", async () => {
    await add(100, "topup_manual");
    await add(10, "first_charge_bonus");
    await add(5, "referral_bonus");
    expect(await withdrawable()).toBe(100);
    const item = crypto.randomUUID();
    await sql`insert into wallet_transactions (user_id, amount_usd, type, reference_id)
      values (${userId}, -15, 'ticket_purchase', ${item})`;
    expect(await withdrawable()).toBe(100);
    // A refunded purchase locks the bonus again.
    await sql`insert into wallet_transactions (user_id, amount_usd, type, reference_id)
      values (${userId}, 15, 'refund', ${item})`;
    expect(await withdrawable()).toBe(100);
  });
});
