import { afterAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { applyTopupConfirmation } from "@/lib/payments/confirmation";

const url = process.env.TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;

suite("late Stars payment (Postgres integration)", () => {
  const sql = postgres(url as string, { max: 2 });
  const userId = 7_000_000_000 + Math.floor(Math.random() * 1_000_000);
  afterAll(async () => {
    await sql`delete from outbox_events where payload->>'notificationId' in
      (select id::text from notifications where user_id = ${userId})`;
    await sql`delete from notifications where user_id = ${userId}`;
    await sql`delete from wallet_transactions where user_id = ${userId}`;
    await sql`delete from wallet_topup_requests where user_id = ${userId}`;
    await sql`delete from users where telegram_id = ${userId}`;
    await sql.end({ timeout: 5 });
  });

  it("credits a paid charge once even though the request expired", async () => {
    await sql`insert into users (telegram_id, username) values (${userId}, 'late-stars')`;
    const [row] = await sql<{ id: string }[]>`
      insert into wallet_topup_requests (user_id, method, status, requested_amount, provider_ref)
      values (${userId}, 'stars', 'expired', 100, ${`stars_${crypto.randomUUID()}`})
      returning id`;
    const input = { requestId: row!.id, amountUsd: 1.5, providerChargeId: `charge_${userId}` };
    expect(await applyTopupConfirmation(sql, input)).toBe(true);
    expect(await applyTopupConfirmation(sql, input)).toBe(false);
  });
});
