import { afterAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { syncUsdRate } from "@/lib/usdRate";

const url = process.env.TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;

suite("automatic USD rate (Postgres integration)", () => {
  const sql = postgres(url as string, { max: 2 });
  const source = (async () =>
    Response.json({
      result: { ask: [{ price: 291_100 }], bid: [{ price: 290_900 }] },
      rates: { tether: 291_000 },
    })) as unknown as typeof fetch;
  const read = async () => {
    const [row] = await sql<{ rate: string; synced: Date | null }[]>`
      select usd_to_toman_rate as rate, usd_rate_synced_at as synced
      from platform_settings where id = true`;
    return { rate: Number(row!.rate), synced: row!.synced };
  };
  let original: number | undefined;
  afterAll(async () => {
    if (original !== undefined) {
      await sql`update platform_settings set usd_to_toman_rate = ${original},
        usd_rate_auto = false, usd_rate_synced_at = null where id = true`;
    }
    await sql.end({ timeout: 5 });
  });

  it("only writes the rate when auto mode is on", async () => {
    original = (await read()).rate;
    await sql`update platform_settings set usd_to_toman_rate = 280000,
      usd_rate_auto = false, usd_rate_synced_at = null where id = true`;
    await syncUsdRate(sql, source);
    expect(await read()).toEqual({ rate: 280_000, synced: null });

    await sql`update platform_settings set usd_rate_auto = true where id = true`;
    await syncUsdRate(sql, source);
    const after = await read();
    expect(after.rate).toBe(291_000);
    expect(after.synced).not.toBeNull();
  });
});
