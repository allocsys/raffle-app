import type { Context, MiddlewareHandler } from "hono";
import type { AppEnv } from "@/lib/appEnv";
import { verifyAdminToken } from "@/lib/auth/adminJwt";
import {
  agentTokenHashMatches,
  agentTokenLimiter,
  hashAgentToken,
  isAgentToken,
  requiredAgentScope,
  type AgentScope,
} from "@/lib/auth/agentTokens";
import { db } from "@/lib/db/client";

// Admin identity is username/email + password, separate from Telegram users.
// The JWT is short-lived (12h) AND re-checked against the DB on every request so a
// deleted/disabled admin loses access immediately, not at token expiry (audit P0-5).
//
// Scoped agent tokens (migration 0021) share this middleware: a Bearer
// token with the `rfa_` prefix takes the agent path instead — hash lookup,
// revoked/expired -> 401, per-token rate limit, then the explicit
// method+path allowlist in lib/auth/agentTokens.ts (default deny 403
// agent_scope_denied). An agent token never satisfies admin-JWT auth: the
// two paths are disjoint by prefix, and routes outside the allowlist
// (money movement, approvals, bans, broadcast, token management, admin
// auth) reject agents whatever scopes they hold.
export function requireAdminAuth(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const header = c.req.header("Authorization");
    const token = header?.startsWith("Bearer ") ? header.slice(7) : null;
    if (!token) return c.json({ error: "missing_authorization" }, 401);

    if (isAgentToken(token)) return agentAuth(c, next, token);

    const payload = await verifyAdminToken(token, c.env.ADMIN_JWT_SECRET);
    if (!payload) return c.json({ error: "invalid_or_expired_token" }, 401);

    const sql = db(c);
    const [admin] = await sql<
      { id: string; username: string; email: string | null; is_enabled: boolean }[]
    >`
      select id, username, email, is_enabled from admins where id = ${payload.sub}
    `;
    if (!admin || !admin.is_enabled) return c.json({ error: "admin_disabled_or_deleted" }, 401);

    c.set("admin", { ...payload, username: admin.username, email: admin.email });
    c.set("principal", { type: "admin", adminId: admin.id, username: admin.username });
    await next();
  };
}

async function agentAuth(
  c: Context<AppEnv>,
  next: () => Promise<void>,
  rawToken: string,
): Promise<Response | void> {
  const sql = db(c);
  const [row] = await sql<
    {
      id: string;
      name: string;
      token_hash: string;
      scopes: string[];
      expires_at: Date | null;
      revoked_at: Date | null;
    }[]
  >`
    select id, name, token_hash, scopes, expires_at, revoked_at
    from agent_tokens where token_hash = ${hashAgentToken(rawToken)}
  `;
  // Unknown, revoked and expired are indistinguishable to the caller.
  if (
    !row ||
    !agentTokenHashMatches(row.token_hash, rawToken) ||
    row.revoked_at !== null ||
    (row.expires_at !== null && new Date(row.expires_at).getTime() <= Date.now())
  ) {
    return c.json({ error: "invalid_or_expired_token" }, 401);
  }

  const decision = agentTokenLimiter.check(`agent:${row.id}`);
  if (!decision.allowed) {
    c.header("Retry-After", String(decision.retryAfterSeconds));
    return c.json(
      {
        error: "rate_limited",
        retryAfterSeconds: decision.retryAfterSeconds,
        message: `Too many requests. Retry after ${decision.retryAfterSeconds} seconds.`,
      },
      429,
    );
  }

  const scopes = row.scopes as AgentScope[];
  const required = requiredAgentScope(c.req.method, c.req.path);
  if (required === null || !scopes.includes(required)) {
    return c.json(
      {
        error: "agent_scope_denied",
        ...(required !== null ? { requiredScope: required } : {}),
      },
      403,
    );
  }

  // last_used_at, throttled: at most one write per token per minute.
  await sql`
    update agent_tokens set last_used_at = now()
    where id = ${row.id}
      and (last_used_at is null or last_used_at < now() - interval '60 seconds')
  `;

  c.set("principal", { type: "agent", tokenId: row.id, name: row.name, scopes });
  // Shape-compatible placeholder for handlers that read c.var.admin;
  // sub is the TOKEN id (not an admins.id) so any missed FK write fails
  // closed instead of impersonating an admin. Agent-reachable handlers
  // attribute via c.var.principal (lib/audit.ts).
  const now = Math.floor(Date.now() / 1000);
  c.set("admin", {
    sub: row.id,
    username: `agent:${row.name}`,
    email: null,
    iat: now,
    exp: now,
  });
  await next();
}
