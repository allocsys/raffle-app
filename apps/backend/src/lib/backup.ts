import { gunzipSync } from "node:zlib";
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

export class RestoreError extends Error {}

const MAX_UNZIPPED_BYTES = 200 * 1024 * 1024;

interface Backup {
  format: string;
  migrations: string[];
  tables: Record<string, string[]>;
}

function parseBackup(file: Buffer): Backup {
  try {
    // Some browsers unzip downloads, so accept plain JSON too.
    const gzipped = file[0] === 0x1f && file[1] === 0x8b;
    const raw = gzipped ? gunzipSync(file, { maxOutputLength: MAX_UNZIPPED_BYTES }) : file;
    const backup = JSON.parse(raw.toString("utf8")) as Backup;
    if (
      backup.format === BACKUP_FORMAT &&
      Array.isArray(backup.migrations) &&
      backup.tables?.admins?.length
    ) {
      return backup;
    }
  } catch {
    // Reported below.
  }
  throw new RestoreError("This is not a raffle backup file.");
}

/**
 * Replaces the whole database with a backup, in one transaction. Only for a
 * fresh database: refuses once listings, money records or sponsors exist.
 * Admins and visitors created since setup are overwritten.
 */
export async function restoreBackup(sql: postgres.Sql, file: Buffer): Promise<void> {
  const backup = parseBackup(file);
  await sql.begin(async (tx) => {
    const applied = new Set(
      (await tx<{ filename: string }[]>`select filename from schema_migrations`).map(
        (r) => r.filename,
      ),
    );
    if (backup.migrations.some((m) => !applied.has(m))) {
      throw new RestoreError("The backup is from a newer version. Deploy the latest code first.");
    }
    const [state] = await tx<{ used: boolean }[]>`
      select exists(select 1 from items) or exists(select 1 from wallet_transactions)
        or exists(select 1 from wallet_topup_requests)
        or exists(select 1 from sponsors) as used`;
    if (state?.used) {
      throw new RestoreError("This database already has data. Restore only into a new one.");
    }

    // Table names come from the uploaded file: accept only real ones.
    const known = new Set(
      (
        await tx<{ tablename: string }[]>`
          select tablename from pg_tables where schemaname = 'public'`
      ).map((r) => r.tablename),
    );
    const names = Object.keys(backup.tables);
    if (names.some((t) => !known.has(t) || SKIP.has(t))) {
      throw new RestoreError("The backup contains an unknown table.");
    }

    // Foreign keys can be circular: drop them, load, then re-add (which revalidates).
    const keys = await tx<{ tbl: string; conname: string; def: string }[]>`
      select conrelid::regclass::text as tbl, conname, pg_get_constraintdef(oid) as def
      from pg_constraint where contype = 'f' and connamespace = 'public'::regnamespace`;
    for (const k of keys) await tx.unsafe(`alter table ${k.tbl} drop constraint "${k.conname}"`);

    await tx`truncate ${tx(names)}`;
    for (const table of names) {
      const columns = await tx<{ column_name: string }[]>`
        select column_name from information_schema.columns
        where table_schema = 'public' and table_name = ${table} and is_generated = 'NEVER'
        order by ordinal_position`;
      const list = columns.map((c) => `"${c.column_name}"`).join(", ");
      const rows = backup.tables[table]!;
      for (let i = 0; i < rows.length; i += 500) {
        await tx.unsafe(
          `insert into "${table}" (${list}) overriding system value
           select ${list} from json_populate_recordset(null::"${table}", $1::text::json)`,
          [`[${rows.slice(i, i + 500).join(",")}]`],
        );
      }
      // Move id sequences past the restored rows.
      for (const { column_name: column } of columns) {
        const [found] = await tx<{ seq: string | null }[]>`
          select pg_get_serial_sequence(${table}, ${column}) as seq`;
        if (found?.seq) {
          await tx.unsafe(
            `select setval($1, coalesce(max("${column}"), 0) + 1, false) from "${table}"`,
            [found.seq],
          );
        }
      }
    }

    for (const k of keys) {
      await tx.unsafe(`alter table ${k.tbl} add constraint "${k.conname}" ${k.def}`);
    }
  });
}
