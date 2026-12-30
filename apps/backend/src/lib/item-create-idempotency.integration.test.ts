import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { makeTestEnv, request, jsonInit, adminHeaders } from "@/test/routeHarness";

// Admin listing creation replay (migration 0030). SKIPPED unless
// TEST_DATABASE_URL points at a disposable, migrated test database.
const url = process.env.TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const tag = `itm-${Math.random().toString(36).slice(2, 10)}`;

suite("item create idempotency (Postgres integration)", () => {
  const sql = postgres(url as string, { max: 4 });
  const env = makeTestEnv({ DATABASE_URL: url as string });
  let adminId = "";

  beforeAll(async () => {
    const [admin] = await sql<{ id: string }[]>`
      insert into admins (username, email, password_hash, password_salt)
      values (${tag}, null, 'x', 'y') returning id`;
    adminId = admin?.id ?? "";
  });

  afterAll(async () => {
    await sql`delete from admin_audit_log where admin_id = ${adminId}`;
    await sql`delete from items where title = ${tag}`;
    await sql`delete from admins where id = ${adminId}`;
    await sql.end();
  });

  it("a repeated key returns the first item; a new key creates another", async () => {
    const body = {
      title: tag,
      valueUsd: 100,
      marginPct: 15,
      endsAt: new Date(Date.now() + 86_400_000).toISOString(),
    };
    const create = async (key: string) => {
      const headers = { ...(await adminHeaders(adminId, env)), "Idempotency-Key": key };
      const res = await request(env, "/api/admin/items", {
        ...jsonInit(body, headers),
        method: "POST",
      });
      expect(res.status).toBe(201);
      return (res.json.item as { id: string }).id;
    };
    const [a, b] = await Promise.all([create(`${tag}-one`), create(`${tag}-one`)]);
    expect(b).toBe(a);
    expect(await create(`${tag}-two`)).not.toBe(a);
  });

  it("a repeated clone key returns the first copy", async () => {
    const post = async (path: string, body: object, key?: string) => {
      const headers = {
        ...(await adminHeaders(adminId, env)),
        ...(key ? { "Idempotency-Key": key } : {}),
      };
      const res = await request(env, path, { ...jsonInit(body, headers), method: "POST" });
      expect(res.status).toBe(201);
      return (res.json.item as { id: string }).id;
    };
    const source = await post("/api/admin/items", {
      title: tag,
      valueUsd: 100,
      marginPct: 15,
      endsAt: new Date(Date.now() + 86_400_000).toISOString(),
    });
    const clone = (key: string) => post(`/api/admin/items/${source}/clone`, { title: tag }, key);
    const [a, b] = await Promise.all([clone(`${tag}-clone`), clone(`${tag}-clone`)]);
    expect(b).toBe(a);
    expect(a).not.toBe(source);
    expect(await clone(`${tag}-clone-2`)).not.toBe(a);
  });
});
