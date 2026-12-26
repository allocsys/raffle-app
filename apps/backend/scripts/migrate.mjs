#!/usr/bin/env node
// Applies any migrations/*.sql files not yet recorded in the schema_migrations tracking table,
// in filename order (files are zero-padded/numbered -- 0001_*, 0002_*, ... -- so a plain lexical
// sort is already the correct order), each inside its own transaction.
//
// Connects DIRECTLY to Postgres via DATABASE_URL -- the same connection string used to provision
// Hyperdrive (see .github/workflows/provision.yml's HYPERDRIVE_PG_CONNECTION_STRING secret) --
// rather than through a Hyperdrive binding, since Hyperdrive is only reachable from inside a
// Cloudflare Worker at runtime, not from a plain Node script or CI job.
//
// Run manually with `npm run migrate` (requires DATABASE_URL in the environment), or
// automatically in CI via .github/workflows/deploy.yml's `migrate` job, which only runs when
// files under apps/backend/migrations/** change on a push to main.
import postgres from "postgres";
import { readdirSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.join(__dirname, "..", "migrations");

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error("DATABASE_URL is not set -- point it at the same Postgres instance Hyperdrive uses.");
  process.exit(1);
}

const sql = postgres(connectionString, { max: 1 });

async function main() {
  // Advisory lock: concurrent migration runs serialize instead of racing (audit P2).
  await sql`select pg_advisory_lock(727272)`;
  try {
    await runMigrations();
  } finally {
    await sql`select pg_advisory_unlock(727272)`;
  }
}

async function runMigrations() {
  await sql`
    create table if not exists schema_migrations (
      filename text primary key,
      applied_at timestamptz not null default now()
    )
  `;
  await sql`alter table schema_migrations add column if not exists checksum text`;

  const appliedRows = await sql`select filename, checksum from schema_migrations`;
  const applied = new Map(appliedRows.map((r) => [r.filename, r.checksum]));

  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  // Checksum guard: editing an already-applied migration is an error, not silently ignored.
  for (const file of files) {
    const stored = applied.get(file);
    if (stored) {
      const current = createHash("sha256")
        .update(readFileSync(path.join(MIGRATIONS_DIR, file)))
        .digest("hex");
      if (current !== stored) {
        throw new Error(
          `Migration ${file} was edited after being applied (checksum mismatch). ` +
            "Add a new migration instead of editing applied ones.",
        );
      }
    }
  }

  const pending = files.filter((f) => !applied.has(f));

  if (pending.length === 0) {
    console.log("No pending migrations.");
    return;
  }

  for (const file of pending) {
    const filePath = path.join(MIGRATIONS_DIR, file);
    console.log(`Applying ${file}...`);
    // sql.file() (rather than reading the file and using sql.unsafe()) runs via the simple
    // query protocol, which is what lets a migration file contain multiple SQL statements --
    // the extended/prepared protocol postgres.js uses by default only allows one statement
    // per query.
    const checksum = createHash("sha256").update(readFileSync(filePath)).digest("hex");
    await sql.begin(async (tx) => {
      await tx.file(filePath);
      await tx`insert into schema_migrations (filename, checksum) values (${file}, ${checksum})`;
    });
    console.log(`Applied ${file}.`);
  }

  console.log(`Applied ${pending.length} migration(s).`);
}

main()
  .catch((err) => {
    console.error("Migration failed:", err);
    process.exitCode = 1;
  })
  .finally(() => sql.end({ timeout: 5 }));
