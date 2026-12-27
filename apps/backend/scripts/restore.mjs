#!/usr/bin/env node
// Restores a backup from the admin panel into a NEW database:
//   DATABASE_URL=... npm run migrate
//   DATABASE_URL=... npm run restore -- raffle-backup-YYYY-MM-DD.json.gz
// Runs in one transaction and refuses a database that already has users or admins.
import postgres from "postgres";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { pathToFileURL } from "node:url";

export async function restoreBackup(sql, buffer) {
  // Some browsers unzip downloads, so accept plain JSON too.
  const raw = buffer[0] === 0x1f && buffer[1] === 0x8b ? gunzipSync(buffer) : buffer;
  const backup = JSON.parse(raw.toString("utf8"));
  if (backup.format !== "raffle-backup-v1") throw new Error("Not a raffle backup file");

  await sql.begin(async (tx) => {
    const applied = new Set(
      (await tx`select filename from schema_migrations`).map((r) => r.filename),
    );
    const missing = backup.migrations.filter((m) => !applied.has(m));
    if (missing.length) throw new Error(`Run migrations first, missing: ${missing.join(", ")}`);
    const [{ used }] = await tx`
      select exists(select 1 from users) or exists(select 1 from admins) as used`;
    if (used) throw new Error("Target database is not empty; refusing to overwrite it");

    // Foreign keys can be circular: drop them, load, then re-add (which revalidates).
    const keys = await tx`
      select conrelid::regclass::text as tbl, conname, pg_get_constraintdef(oid) as def
      from pg_constraint where contype = 'f' and connamespace = 'public'::regnamespace`;
    for (const k of keys) {
      await tx.unsafe(`alter table ${k.tbl} drop constraint "${k.conname}"`);
    }

    const names = Object.keys(backup.tables);
    if (names.length) await tx`truncate ${tx(names)}`;

    for (const table of names) {
      const columns = await tx`
        select column_name from information_schema.columns
        where table_schema = 'public' and table_name = ${table} and is_generated = 'NEVER'
        order by ordinal_position`;
      if (!columns.length) throw new Error(`Unknown table in backup: ${table}`);
      const list = columns.map((c) => `"${c.column_name}"`).join(", ");
      for (const row of backup.tables[table]) {
        await tx.unsafe(
          `insert into "${table}" (${list}) overriding system value
           select ${list} from json_populate_record(null::"${table}", $1::text::json)`,
          [row],
        );
      }
      // Move id sequences past the restored rows.
      for (const { column_name: column } of columns) {
        const [{ seq }] = await tx`select pg_get_serial_sequence(${table}, ${column}) as seq`;
        if (seq) {
          await tx.unsafe(
            `select setval($1, coalesce(max("${column}"), 0) + 1, false) from "${table}"`,
            [seq],
          );
        }
      }
    }

    for (const k of keys) {
      await tx.unsafe(`alter table ${k.tbl} add constraint "${k.conname}" ${k.def}`);
    }
  });
  return Object.fromEntries(Object.entries(backup.tables).map(([t, rows]) => [t, rows.length]));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2];
  if (!process.env.DATABASE_URL || !file) {
    console.error("Usage: DATABASE_URL=... npm run restore -- <backup file>");
    process.exit(1);
  }
  const sql = postgres(process.env.DATABASE_URL, { max: 1 });
  try {
    console.log(await restoreBackup(sql, readFileSync(file)));
  } finally {
    await sql.end();
  }
}
