import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { makeTestEnv, request, jsonInit, adminHeaders } from "@/test/routeHarness";
import { hashAgentToken } from "@/lib/auth/agentTokens";

// Scoped agent tokens (migration 0021): creation raw-once + hash at rest,
// scope matrix, money routes denied with every scope, revoked/expired
// 401, audit actor attribution, per-token rate limit, admin JWT
// unaffected. SKIPPED unless TEST_DATABASE_URL points at a disposable,
// migrated (through 0021) test database. Never production. Hermetic:
// unique admin/token names, everything deleted in afterAll.
const url = process.env.TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const tag = `agt-${Math.random().toString(36).slice(2, 10)}`;
const FAKE_ID = "123e4567-e89b-12d3-a456-426614174000";

suite("agent tokens (Postgres integration)", () => {
  const sql = postgres(url as string, { max: 6 });
  const env = makeTestEnv({ DATABASE_URL: url as string });
  let adminId = "";
  let settingsUpdatedBy: string | null = null;
  const tokenIds: string[] = [];
  const itemIds: string[] = [];

  async function asAdmin(path: string, body?: unknown, method = "POST") {
    const headers = await adminHeaders(adminId, env);
    if (body === undefined) return request(env, path, { method, headers });
    return request(env, path, { ...jsonInit(body, headers), method });
  }
  function asAgent(raw: string, path: string, body?: unknown, method = "GET") {
    const headers = { Authorization: `Bearer ${raw}` };
    if (body === undefined) return request(env, path, { method, headers });
    return request(env, path, { ...jsonInit(body, headers), method });
  }
  async function mint(name: string, scopes: string[], expiresInDays?: number) {
    const res = await asAdmin("/api/admin/agent-tokens", {
      name: `${tag}-${name}`,
      scopes,
      ...(expiresInDays !== undefined ? { expiresInDays } : {}),
    });
    expect(res.status).toBe(201);
    tokenIds.push(res.json.id as string);
    return res.json as { id: string; token: string; scopes: string[]; expiresAt: string | null };
  }

  beforeAll(async () => {
    const [admin] = await sql<{ id: string }[]>`
      insert into admins (username, email, password_hash, password_salt)
      values (${tag + "-admin"}, null, 'x', 'y') returning id`;
    adminId = admin?.id ?? "";
    const [settings] = await sql<{ updated_by: string | null }[]>`
      select updated_by from platform_settings where id = true`;
    settingsUpdatedBy = settings?.updated_by ?? null;
  });

  afterAll(async () => {
    if (itemIds.length > 0) {
      await sql`delete from admin_audit_log where entity_id = any(${itemIds})`;
      await sql`delete from items where id = any(${itemIds})`;
    }
    if (tokenIds.length > 0) {
      await sql`delete from admin_audit_log where entity_id = any(${tokenIds})`;
      await sql`delete from admin_audit_log where actor_id = any(${tokenIds}::uuid[])`;
      await sql`delete from agent_tokens where id = any(${tokenIds}::uuid[])`;
    }
    await sql`update platform_settings set updated_by = ${settingsUpdatedBy} where id = true`;
    if (adminId) await sql`delete from admins where id = ${adminId}`;
    await sql.end();
  });

  it("creates once: raw token returned, only hash stored, list hides both", async () => {
    const created = await mint("all", [
      "items:write",
      "settings:write",
      "reports:read",
      "queues:read",
    ]);
    expect(created.token).toMatch(/^rfa_[A-Za-z0-9_-]{43}$/);
    expect(created.expiresAt).toBeNull();

    const [row] = await sql<{ token_hash: string; created_by: string }[]>`
      select token_hash, created_by from agent_tokens where id = ${created.id}`;
    expect(row?.token_hash).toBe(hashAgentToken(created.token));
    expect(row?.token_hash).not.toContain(created.token);
    expect(row?.created_by).toBe(adminId);

    const list = await asAdmin("/api/admin/agent-tokens", undefined, "GET");
    expect(list.status).toBe(200);
    const mine = (list.json.tokens as Record<string, unknown>[]).find((t) => t.id === created.id);
    expect(mine).toBeTruthy();
    expect(mine).not.toHaveProperty("token");
    expect(mine).not.toHaveProperty("tokenHash");
    expect(JSON.stringify(list.json)).not.toContain(created.token);
    expect(JSON.stringify(list.json)).not.toContain(hashAgentToken(created.token));

    // Audit: create attributed to the admin, no token/hash in metadata.
    const [audit] = await sql<
      { admin_id: string; actor_type: string; metadata: Record<string, unknown> }[]
    >`select admin_id, actor_type, metadata from admin_audit_log
      where entity_id = ${created.id} and action = 'agent_token.create'`;
    expect(audit?.admin_id).toBe(adminId);
    expect(audit?.actor_type).toBe("admin");
    expect(JSON.stringify(audit?.metadata)).not.toContain(created.token);
  });

  it("validates create input and requires admin JWT", async () => {
    for (const [body, error] of [
      [{ name: "", scopes: ["items:write"] }, "invalid_agent_token_name"],
      [{ name: "x", scopes: [] }, "invalid_agent_token_scopes"],
      [{ name: "x", scopes: ["money:write"] }, "invalid_agent_token_scopes"],
      [{ name: "x", scopes: ["items:write"], expiresInDays: 0 }, "invalid_agent_token_expiry"],
      [{ name: "x", scopes: ["items:write"], expiresInDays: 366 }, "invalid_agent_token_expiry"],
      [{ name: "x", scopes: ["items:write"], bogus: 1 }, "validation_failed"],
    ] as const) {
      const res = await asAdmin("/api/admin/agent-tokens", body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.json.error).toBe(error);
    }
    const anon = await request(env, "/api/admin/agent-tokens", jsonInit({ name: "x", scopes: [] }));
    expect(anon.status).toBe(401);
  });

  it("scope matrix: each scope reaches only its slice", async () => {
    const items = await mint("items", ["items:write"]);
    const settings = await mint("settings", ["settings:write"]);
    const reports = await mint("reports", ["reports:read"]);
    const queues = await mint("queues", ["queues:read"]);

    // Allowed reads per scope.
    expect((await asAgent(items.token, "/api/admin/items")).status).toBe(200);
    expect((await asAgent(settings.token, "/api/admin/settings")).status).toBe(200);
    expect((await asAgent(reports.token, "/api/admin/stats")).status).toBe(200);
    expect((await asAgent(reports.token, "/api/admin/audit")).status).toBe(200);
    expect((await asAgent(reports.token, "/api/admin/outbox")).status).toBe(200);
    expect((await asAgent(queues.token, "/api/admin/topups")).status).toBe(200);
    expect((await asAgent(queues.token, "/admin/queues/withdrawals")).status).toBe(200);
    expect((await asAgent(queues.token, "/api/admin/users")).status).toBe(200);
    expect((await asAgent(queues.token, "/api/admin/sponsors")).status).toBe(200);
    expect((await asAgent(queues.token, "/api/admin/campaigns")).status).toBe(200);

    // Cross-scope denial carries requiredScope + envelope requestId.
    const denied = await asAgent(queues.token, "/api/admin/stats");
    expect(denied.status).toBe(403);
    expect(denied.json.error).toBe("agent_scope_denied");
    expect(denied.json.requiredScope).toBe("reports:read");
    expect(typeof denied.json.requestId).toBe("string");
    expect((await asAgent(reports.token, "/api/admin/items")).status).toBe(403);
    expect((await asAgent(items.token, "/api/admin/settings")).status).toBe(403);
    expect((await asAgent(settings.token, "/api/admin/items", { title: "x" }, "POST")).status).toBe(
      403,
    );
    expect(
      (await asAgent(queues.token, "/api/admin/settings/payment-config", {}, "PUT")).status,
    ).toBe(403);

    // settings:write can write payment-config (re-send current value: no-op).
    const current = await asAgent(settings.token, "/api/admin/settings/payment-config");
    const write = await asAgent(
      settings.token,
      "/api/admin/settings/payment-config",
      { supportUrl: (current.json.supportUrl as string | null) ?? null },
      "PUT",
    );
    expect(write.status).toBe(200);
    const [audit] = await sql<
      { admin_id: string | null; actor_type: string; actor_id: string; actor_name: string }[]
    >`select admin_id, actor_type, actor_id, actor_name from admin_audit_log
      where action = 'settings.payment_config_update' and actor_id = ${settings.id}
      order by created_at desc limit 1`;
    expect(audit?.admin_id).toBeNull();
    expect(audit?.actor_type).toBe("agent");
    expect(audit?.actor_name).toBe(`${tag}-settings`);
    const [settingsRow] = await sql<{ updated_by: string | null }[]>`
      select updated_by from platform_settings where id = true`;
    expect(settingsRow?.updated_by).toBeNull();

    // last_used_at recorded after use.
    const [used] = await sql<{ last_used_at: Date | null }[]>`
      select last_used_at from agent_tokens where id = ${settings.id}`;
    expect(used?.last_used_at).not.toBeNull();
  });

  it("items:write creates + pauses an item, audit actor is the agent", async () => {
    const items = await mint("itemwriter", ["items:write"]);
    const created = await asAgent(
      items.token,
      "/api/admin/items",
      {
        title: `${tag} item`,
        valueUsd: 50,
        marginPct: 15,
        ticketPriceUsd: 1,
        endsAt: new Date(Date.now() + 86_400_000).toISOString(),
      },
      "POST",
    );
    expect(created.status).toBe(201);
    const itemId = (created.json.item as { id: string }).id;
    itemIds.push(itemId);

    const paused = await asAgent(items.token, `/api/admin/items/${itemId}/pause`, {}, "POST");
    expect(paused.status).toBe(200);

    const audits = await sql<
      { action: string; admin_id: string | null; actor_type: string; actor_name: string }[]
    >`select action, admin_id, actor_type, actor_name from admin_audit_log
      where entity_id = ${itemId} order by created_at`;
    expect(audits.map((a) => a.action)).toEqual(["item.create", "item.pause"]);
    for (const a of audits) {
      expect(a.admin_id).toBeNull();
      expect(a.actor_type).toBe("agent");
      expect(a.actor_name).toBe(`${tag}-itemwriter`);
    }

    // Audit read (reports:read) exposes the actor additively.
    const reports = await mint("auditreader", ["reports:read"]);
    const read = await asAgent(reports.token, "/api/admin/audit?limit=50");
    expect(read.status).toBe(200);
    const entry = (read.json.entries as Record<string, unknown>[]).find(
      (e) => e.targetId === itemId && e.action === "item.create",
    );
    expect(entry?.actorType).toBe("agent");
    expect(entry?.actorName).toBe(`${tag}-itemwriter`);
    expect(entry?.adminId).toBeNull();
  });

  it("money/approval/ban/broadcast/token routes denied even with all scopes", async () => {
    const all = await mint("allscopes", [
      "items:write",
      "settings:write",
      "reports:read",
      "queues:read",
    ]);
    const denied: [string, string][] = [
      ["POST", `/api/admin/topups/${FAKE_ID}/approve`],
      ["POST", `/api/admin/topups/${FAKE_ID}/reject`],
      ["POST", `/api/admin/withdrawals/${FAKE_ID}/approve`],
      ["POST", `/api/admin/withdrawals/${FAKE_ID}/reject`],
      ["POST", `/api/admin/kyc/${FAKE_ID}/approve`],
      ["POST", `/api/admin/campaigns/${FAKE_ID}/escrow/confirm`],
      ["POST", `/api/admin/campaigns/${FAKE_ID}/escrow/reject`],
      ["POST", `/api/admin/campaigns/${FAKE_ID}/void`],
      ["POST", `/api/admin/campaigns/${FAKE_ID}/release-share`],
      ["POST", `/api/admin/campaigns/${FAKE_ID}/approve`],
      ["POST", `/api/admin/sponsors/${FAKE_ID}/approve`],
      ["POST", `/api/admin/sponsors/${FAKE_ID}/ban`],
      ["POST", `/api/admin/users/123456789/adjust-balance`],
      ["POST", `/api/admin/users/123456789/ban`],
      ["POST", "/api/admin/broadcast"],
      ["POST", `/api/admin/outbox/${FAKE_ID}/requeue`],
      ["DELETE", `/api/admin/items/${FAKE_ID}`],
      ["POST", "/api/admin/agent-tokens"],
      ["GET", "/api/admin/agent-tokens"],
      ["DELETE", `/api/admin/agent-tokens/${all.id}`],
      ["GET", "/api/admin/auth/me"],
    ];
    for (const [method, path] of denied) {
      const res = await asAgent(all.token, path, method === "GET" ? undefined : {}, method);
      expect(res.status, `${method} ${path}`).toBe(403);
      expect(res.json.error, `${method} ${path}`).toBe("agent_scope_denied");
    }
    // Agent token is not a user session either.
    const me = await asAgent(all.token, "/api/auth/me");
    expect(me.status).toBe(401);
  });

  it("revoked and expired tokens are 401; revoke is idempotent + audited", async () => {
    const doomed = await mint("doomed", ["queues:read"]);
    expect((await asAgent(doomed.token, "/api/admin/topups")).status).toBe(200);

    const revoke = await asAdmin(`/api/admin/agent-tokens/${doomed.id}`, undefined, "DELETE");
    expect(revoke.status).toBe(200);
    expect(revoke.json.ok).toBe(true);
    const again = await asAdmin(`/api/admin/agent-tokens/${doomed.id}`, undefined, "DELETE");
    expect(again.status).toBe(200);
    expect(again.json.alreadyRevoked).toBe(true);
    expect((await asAgent(doomed.token, "/api/admin/topups")).status).toBe(401);

    const missing = await asAdmin(`/api/admin/agent-tokens/${FAKE_ID}`, undefined, "DELETE");
    expect(missing.status).toBe(404);
    expect(missing.json.error).toBe("agent_token_not_found");

    const expiring = await mint("expiring", ["queues:read"], 1);
    expect(expiring.expiresAt).not.toBeNull();
    await sql`update agent_tokens set created_at = now() - interval '2 days',
        expires_at = now() - interval '1 minute'
      where id = ${expiring.id}`;
    expect((await asAgent(expiring.token, "/api/admin/topups")).status).toBe(401);

    const unknown = await asAgent(`rfa_${"A".repeat(43)}`, "/api/admin/topups");
    expect(unknown.status).toBe(401);
    expect(unknown.json.error).toBe("invalid_or_expired_token");
  });

  it("rate limits per token at 120/min with Retry-After", async () => {
    const noisy = await mint("noisy", ["queues:read"]);
    let last = await asAgent(noisy.token, "/api/admin/topups");
    for (let i = 0; i < 130 && last.status === 200; i++) {
      last = await asAgent(noisy.token, "/api/admin/topups");
    }
    expect(last.status).toBe(429);
    expect(last.json.error).toBe("rate_limited");
    expect(Number(last.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1);
    // A different token still has budget.
    const calm = await mint("calm", ["queues:read"]);
    expect((await asAgent(calm.token, "/api/admin/topups")).status).toBe(200);
  });

  it("admin JWT is unaffected", async () => {
    expect((await asAdmin("/api/admin/stats", undefined, "GET")).status).toBe(200);
    expect((await asAdmin("/api/admin/agent-tokens", undefined, "GET")).status).toBe(200);
    const bad = await request(env, "/api/admin/stats", {
      headers: { Authorization: "Bearer not-a-jwt" },
    });
    expect(bad.status).toBe(401);
  });
});
