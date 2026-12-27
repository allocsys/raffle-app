import { Hono } from "hono";
import type { AppEnv } from "@/lib/appEnv";
import { db } from "@/lib/db/client";
import { requireAdminAuth } from "@/api/middleware/adminAuth";
import { isUuid } from "@/lib/http";
import { parseSchemaBody } from "@/lib/schema";
import { auditActor, writeAdminAudit } from "@/lib/audit";
import { generateAgentToken, hashAgentToken, parseAgentTokenCreate } from "@/lib/auth/agentTokens";

// Scoped agent-token management (migration 0021). Mounted at both
// /api/admin/agent-tokens and /admin/agent-tokens. ADMIN JWT ONLY: these
// paths are absent from the agent allowlist, so an agent token gets 403
// agent_scope_denied here whatever scopes it holds — an agent can never
// mint, list or revoke tokens.
//
//   POST   /api/admin/agent-tokens {name, scopes, expiresInDays?}
//          -> 201 {id, name, scopes, expiresAt, createdAt, token}
//          `token` (rfa_...) is returned exactly once; only its SHA-256
//          hash is stored and it can never be read back.
//   GET    /api/admin/agent-tokens
//          -> {tokens: [{id, name, scopes, createdAt, expiresAt,
//             lastUsedAt, revokedAt, createdBy}]}  (never hash/token)
//   DELETE /api/admin/agent-tokens/:id -> {ok, id, revokedAt} (idempotent)
export const adminAgentTokensRoute = new Hono<AppEnv>();

interface AgentTokenRow {
  id: string;
  name: string;
  scopes: string[];
  created_at: Date;
  expires_at: Date | null;
  last_used_at: Date | null;
  revoked_at: Date | null;
  created_by: string | null;
}

function toTokenResponse(row: AgentTokenRow) {
  return {
    id: row.id,
    name: row.name,
    scopes: row.scopes,
    createdAt: new Date(row.created_at).toISOString(),
    expiresAt: row.expires_at ? new Date(row.expires_at).toISOString() : null,
    lastUsedAt: row.last_used_at ? new Date(row.last_used_at).toISOString() : null,
    revokedAt: row.revoked_at ? new Date(row.revoked_at).toISOString() : null,
    createdBy: row.created_by,
  };
}

adminAgentTokensRoute.post("/", requireAdminAuth(), async (c) => {
  const parsedBody = await parseSchemaBody(c.req, {
    name: { type: "string", error: "invalid_agent_token_name" },
    scopes: { type: "array", error: "invalid_agent_token_scopes" },
    expiresInDays: { type: "integer", nullable: true, error: "invalid_agent_token_expiry" },
  });
  if (!parsedBody.ok) return c.json({ error: parsedBody.error, field: parsedBody.field }, 400);
  const parsed = parseAgentTokenCreate(parsedBody.body);
  if (!parsed.ok) return c.json({ error: parsed.error, field: parsed.field }, 400);
  const { name, scopes, expiresInDays } = parsed.value;

  const rawToken = generateAgentToken();
  const sql = db(c);
  const row = await sql.begin(async (tx) => {
    const [created] = await tx<AgentTokenRow[]>`
      insert into agent_tokens (name, token_hash, scopes, expires_at, created_by)
      values (
        ${name}, ${hashAgentToken(rawToken)}, ${scopes}::text[],
        ${expiresInDays === null ? null : new Date(Date.now() + expiresInDays * 86_400_000)},
        ${c.var.admin.sub}
      )
      returning id, name, scopes, created_at, expires_at, last_used_at, revoked_at, created_by
    `;
    if (!created) throw new Error("agent token insert returned no row");
    await writeAdminAudit(tx, {
      ...auditActor(c.var.principal),
      action: "agent_token.create",
      entityType: "agent_token",
      entityId: created.id,
      // Scopes/name only — never the raw token or its hash.
      metadata: { name, scopes, expiresInDays },
    });
    return created;
  });
  return c.json({ ...toTokenResponse(row), token: rawToken }, 201);
});

adminAgentTokensRoute.get("/", requireAdminAuth(), async (c) => {
  const sql = db(c);
  const rows = await sql<AgentTokenRow[]>`
    select id, name, scopes, created_at, expires_at, last_used_at, revoked_at, created_by
    from agent_tokens
    order by created_at desc, id desc
    limit 200
  `;
  return c.json({ tokens: rows.map(toTokenResponse) });
});

adminAgentTokensRoute.delete("/:id", requireAdminAuth(), async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "invalid_id" }, 400);
  const sql = db(c);
  const result = await sql.begin(async (tx) => {
    const [row] = await tx<{ id: string; name: string; revoked_at: Date | null }[]>`
      select id, name, revoked_at from agent_tokens where id = ${id} for update
    `;
    if (!row) return null;
    if (row.revoked_at !== null) return { id: row.id, revokedAt: row.revoked_at, already: true };
    const [updated] = await tx<{ revoked_at: Date }[]>`
      update agent_tokens set revoked_at = now() where id = ${id}
      returning revoked_at
    `;
    await writeAdminAudit(tx, {
      ...auditActor(c.var.principal),
      action: "agent_token.revoke",
      entityType: "agent_token",
      entityId: id,
      metadata: { name: row.name },
    });
    return { id, revokedAt: updated?.revoked_at ?? new Date(), already: false };
  });
  if (!result) return c.json({ error: "agent_token_not_found" }, 404);
  return c.json({
    ok: true,
    id: result.id,
    revokedAt: new Date(result.revokedAt).toISOString(),
    ...(result.already ? { alreadyRevoked: true } : {}),
  });
});
