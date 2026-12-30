import { afterAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { CLEANUP_SECTIONS, runCleanup } from "@/lib/dbCleanup";

// Every section together must truncate cleanly. Runs inside a rolled-back
// transaction, so no data is lost. SKIPPED unless TEST_DATABASE_URL is set.
const url = process.env.TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;

suite("admin cleanup (Postgres integration)", () => {
  const sql = postgres(url as string, { max: 1 });
  afterAll(async () => {
    await sql.end();
  });

  it("can clear the users section with everything it requires", async () => {
    const rollback = new Error("rollback");
    await expect(
      sql.begin(async (tx) => {
        const nested = {
          begin: (fn: (t: postgres.TransactionSql) => Promise<unknown>) => fn(tx),
        } as unknown as postgres.Sql;
        await runCleanup(nested, Object.keys(CLEANUP_SECTIONS));
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });
});
