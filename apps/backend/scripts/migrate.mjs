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
import { readdirSync } from "node:fs";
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
  await sql`
    create table if not exists schema_migrations (
      filename text primary key,
      applied_at timestamptz not null default now()
    )
  `;

  const appliedRows = await sql`select filename from schema_migrations`;
  const applied = new Set(appliedRows.map((r) => r.filename));

  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort();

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
    await sql.begin(async (tx) => {
      await tx.file(filePath);
      await tx`insert into schema_migrations (filename) values (${file})`;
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
