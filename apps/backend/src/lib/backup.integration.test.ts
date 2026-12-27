import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { execFileSync } from "node:child_process";
import { gunzipSync, gzipSync } from "node:zlib";
import { createBackup, restoreBackup } from "@/lib/backup";
import { hashPassword } from "@/lib/auth/password";
import { adminHeaders, jsonInit, makeTestEnv, request } from "@/test/routeHarness";

const url = process.env.TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;

suite("database backup (Postgres integration)", () => {
  const sql = postgres(url as string, { max: 2 });
  const name = `restore_${Date.now()}`;
  const targetUrl = url ? Object.assign(new URL(url), { pathname: `/${name}` }).toString() : "";
  const userId = 7_200_000_000 + Math.floor(Math.random() * 1_000_000);
  // Earlier runs against the same database must not use up the hourly limit.
  beforeAll(async () => {
    await sql`delete from rate_limit_hits`;
  });
  afterAll(async () => {
    await sql`delete from users where telegram_id = ${userId}`;
    await sql`delete from admins where username = ${`rs${userId}`}`;
    await sql.unsafe(`drop database if exists ${name} with (force)`);
    await sql.end({ timeout: 5 });
  });

  it("restores every row into a fresh database and keeps ids usable", async () => {
    await sql`insert into users (telegram_id, username) values (${userId}, 'backup-user')`;
    // A backup must hold an admin; restore also requires a source without one to fail.
    await sql`insert into admins (username, password_hash, password_salt, password_iterations)
      values (${`rs${userId}`}, 'h', 's', 1)`;
    await sql.unsafe(`create database ${name}`);
    execFileSync("node", ["scripts/migrate.mjs"], {
      env: { ...process.env, DATABASE_URL: targetUrl },
      stdio: "ignore",
    });
    const file = gzipSync(await createBackup(sql));
    const target = postgres(targetUrl, { max: 1 });
    try {
      await restoreBackup(target, file);
      const restored = JSON.parse(await createBackup(target));
      const original = JSON.parse(gunzipSync(file).toString());
      for (const table of Object.keys(original.tables)) {
        expect(restored.tables[table].sort(), table).toEqual(original.tables[table].sort());
      }
      await expect(restoreBackup(target, Buffer.from("junk"))).rejects.toThrow("not a raffle");
      await target`insert into wallet_topup_requests (user_id, method, status, requested_amount)
        values (${userId}, 'stars', 'pending', 1)`;
      await expect(restoreBackup(target, file)).rejects.toThrow("already has data");
    } finally {
      await target.end({ timeout: 5 });
    }
  });

  it("requires the admin's password", async () => {
    const { hash, salt, iterations } = await hashPassword("correct-horse-battery");
    const [admin] = await sql<{ id: string }[]>`
      insert into admins (username, password_hash, password_salt, password_iterations)
      values (${`bk${userId}`}, ${hash}, ${salt}, ${iterations}) returning id`;
    const env = makeTestEnv({ DATABASE_URL: url as string });
    const call = async (password: string) =>
      request(
        env,
        "/api/admin/backup",
        jsonInit({ password }, await adminHeaders(String(admin!.id), env)),
      );
    try {
      expect((await call("wrong")).status).toBe(403);
      const res = await call("correct-horse-battery");
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("application/gzip");
    } finally {
      await sql`delete from admin_audit_log where admin_id = ${admin!.id}`;
      await sql`delete from admins where id = ${admin!.id}`;
    }
  });

  it("accepts an uploaded file over the normal body limit and refuses bad ones", async () => {
    const { hash, salt, iterations } = await hashPassword("correct-horse-battery");
    const [admin] = await sql<{ id: string }[]>`
      insert into admins (username, password_hash, password_salt, password_iterations)
      values (${`up${userId}`}, ${hash}, ${salt}, ${iterations}) returning id`;
    const env = makeTestEnv({ DATABASE_URL: url as string });
    try {
      const form = new FormData();
      form.append("password", "correct-horse-battery");
      form.append("file", new Blob(["x".repeat(100 * 1024)]), "bad.json.gz");
      const res = await request(env, "/api/admin/restore", {
        method: "POST",
        headers: await adminHeaders(String(admin!.id), env),
        body: form,
      });
      expect(res.status).toBe(409);
      expect(res.json.message).toBe("This is not a raffle backup file.");
    } finally {
      await sql`delete from admins where id = ${admin!.id}`;
    }
  });
});
