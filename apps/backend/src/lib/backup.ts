import type postgres from "postgres";

export const BACKUP_FORMAT = "raffle-backup-v1";
// Transient or owned by the migration runner.
const SKIP = new Set(["schema_migrations", "rate_limit_hits"]);

/**
 * Every row of every public table from one consistent snapshot. Rows stay as
 * the JSON text Postgres produced, so bigints and numerics lose no precision.
 */
export async function createBackup(sql: postgres.Sql): Promise<string> {
  return sql.begin("isolation level repeatable read read only", async (tx) => {
    const migrations = await tx<{ filename: string }[]>`
      select filename from schema_migrations order by filename`;
    const tables = await tx<{ tablename: string }[]>`
      select tablename from pg_tables where schemaname = 'public' order by tablename`;
    const data: Record<string, string[]> = {};
    for (const { tablename } of tables) {
      if (SKIP.has(tablename)) continue;
      const rows = await tx<{ row: string }[]>`
        select row_to_json(t)::text as row from ${tx(tablename)} t`;
      data[tablename] = rows.map((r) => r.row);
    }
    return JSON.stringify({
      format: BACKUP_FORMAT,
      createdAt: new Date().toISOString(),
      migrations: migrations.map((m) => m.filename),
      tables: data,
    });
  }) as Promise<string>;
}
