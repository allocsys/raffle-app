// Scoped agent tokens (migration 0021).
//
// An agent token lets an automated agent use a narrow slice of the admin
// API without a human admin session. Wire format (ONE header, documented
// for clients): `Authorization: Bearer rfa_<base64url>` — the `rfa_`
// prefix is how requireAdminAuth tells it apart from an admin JWT, and an
// agent token never satisfies admin-JWT auth anywhere else.
//
// Security shape:
//  - Raw token = `rfa_` + 32 random bytes, base64url. Shown once at
//    creation; only its SHA-256 hash is stored (lookup by hash, then a
//    constant-time compare of the stored vs computed hash).
//  - Explicit allowlist below: method + path pattern -> required scope.
//    Anything not listed is denied for agent tokens (403
//    agent_scope_denied) even with every scope — that includes all money
//    movement (topup/withdrawal approve/reject, escrow confirm/reject/
//    void/release-share, adjust-balance), ban/unban, broadcast, sponsor/
//    campaign approve/reject, outbox requeue, item delete, admin auth and
//    agent-token management itself.
//  - Revoked/expired/unknown tokens are all the same 401.
//  - ~120 requests/minute/token (in-process; one instance, same rationale
//    as the other authed-write limiters in lib/auth/rateLimit.ts).
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { RateLimiter } from "@/lib/auth/rateLimit";

export const AGENT_SCOPES = [
  "items:write",
  "settings:write",
  "reports:read",
  "queues:read",
] as const;
export type AgentScope = (typeof AGENT_SCOPES)[number];

export const AGENT_TOKEN_PREFIX = "rfa_";
export const AGENT_TOKEN_NAME_MAX = 80;
export const AGENT_TOKEN_MAX_EXPIRY_DAYS = 365;

/** 120/min/token: generous for an agent polling queues, bounds runaways. */
export const agentTokenLimiter = new RateLimiter(120, 60 * 1000);

export function isAgentToken(value: string): boolean {
  return value.startsWith(AGENT_TOKEN_PREFIX);
}

/** Mint a raw token. Returned to the admin exactly once; never stored. */
export function generateAgentToken(): string {
  return AGENT_TOKEN_PREFIX + randomBytes(32).toString("base64url");
}

export function hashAgentToken(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

/** Constant-time hash equality (both are sha256 hex from our own code). */
export function agentTokenHashMatches(storedHash: string, raw: string): boolean {
  const computed = Buffer.from(hashAgentToken(raw), "hex");
  const stored = Buffer.from(storedHash, "hex");
  return stored.length === computed.length && timingSafeEqual(stored, computed);
}

// ---- Creation input validation -------------------------------------------

export interface AgentTokenCreateInput {
  name: string;
  scopes: AgentScope[];
  expiresInDays: number | null;
}

export type AgentTokenCreateResult =
  { ok: true; value: AgentTokenCreateInput } | { ok: false; error: string; field: string };

/**
 * Validate {name, scopes, expiresInDays?}. Scopes must be a non-empty
 * array drawn only from AGENT_SCOPES (duplicates collapse, order kept);
 * name 1-80 chars after trim; expiresInDays an integer 1-365 or absent/
 * null (no expiry).
 */
export function parseAgentTokenCreate(body: Record<string, unknown>): AgentTokenCreateResult {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (name.length < 1 || name.length > AGENT_TOKEN_NAME_MAX) {
    return { ok: false, error: "invalid_agent_token_name", field: "name" };
  }
  if (!Array.isArray(body.scopes) || body.scopes.length === 0) {
    return { ok: false, error: "invalid_agent_token_scopes", field: "scopes" };
  }
  const scopes: AgentScope[] = [];
  for (const scope of body.scopes) {
    if (typeof scope !== "string" || !(AGENT_SCOPES as readonly string[]).includes(scope)) {
      return { ok: false, error: "invalid_agent_token_scopes", field: "scopes" };
    }
    if (!scopes.includes(scope as AgentScope)) scopes.push(scope as AgentScope);
  }
  let expiresInDays: number | null = null;
  if (body.expiresInDays !== undefined && body.expiresInDays !== null) {
    const days = body.expiresInDays;
    if (
      typeof days !== "number" ||
      !Number.isInteger(days) ||
      days < 1 ||
      days > AGENT_TOKEN_MAX_EXPIRY_DAYS
    ) {
      return { ok: false, error: "invalid_agent_token_expiry", field: "expiresInDays" };
    }
    expiresInDays = days;
  }
  return { ok: true, value: { name, scopes, expiresInDays } };
}

// ---- Allowlist ------------------------------------------------------------
//
// Paths are normalised by stripping the mount prefix (`/api/admin` or
// `/admin`), so both mounts share one table. `:id` matches one segment.
// Reads that a write scope needs to do its job (GET item/settings before
// editing) ride along with that scope; everything else needs its own.

interface AllowRule {
  method: string;
  pattern: RegExp;
  scope: AgentScope;
}

function rule(method: string, path: string, scope: AgentScope): AllowRule {
  const source = path
    .split("/")
    .map((seg) => (seg.startsWith(":") ? "[^/]+" : seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
    .join("/");
  return { method, pattern: new RegExp(`^${source}/?$`), scope };
}

export const AGENT_ALLOWLIST: readonly AllowRule[] = [
  // items:write — create/edit/pause/resume/end/clone/featured (+ reads).
  // DELETE /items/:id is deliberately absent: not in the approved design.
  rule("GET", "/items", "items:write"),
  rule("GET", "/items/:id", "items:write"),
  rule("POST", "/items", "items:write"),
  rule("PUT", "/items/:id", "items:write"),
  rule("PATCH", "/items/:id/pause", "items:write"),
  rule("PATCH", "/items/:id/featured", "items:write"),
  rule("POST", "/items/:id/clone", "items:write"),
  rule("POST", "/items/:id/pause", "items:write"),
  rule("POST", "/items/:id/resume", "items:write"),
  rule("POST", "/items/:id/end", "items:write"),
  // settings:write — platform settings, payment config, sponsor economics.
  rule("GET", "/settings", "settings:write"),
  rule("PUT", "/settings", "settings:write"),
  rule("GET", "/settings/payment-config", "settings:write"),
  rule("PUT", "/settings/payment-config", "settings:write"),
  rule("GET", "/settings/sponsor-economics", "settings:write"),
  rule("PUT", "/settings/sponsor-economics", "settings:write"),
  // reports:read — stats, timeseries, CSV exports, audit + outbox reads.
  // POST /outbox/:id/requeue is a write and stays admin-only.
  rule("GET", "/stats", "reports:read"),
  rule("GET", "/stats/timeseries", "reports:read"),
  rule("GET", "/stats/audit-log", "reports:read"),
  rule("GET", "/audit", "reports:read"),
  rule("GET", "/outbox", "reports:read"),
  rule("GET", "/export/:file", "reports:read"),
  // queues:read — read-only queue/user/sponsor/campaign lists + details.
  // Both mount shapes: /api/admin/topups and /admin/queues/topups.
  rule("GET", "/topups", "queues:read"),
  rule("GET", "/queues/topups", "queues:read"),
  rule("GET", "/withdrawals", "queues:read"),
  rule("GET", "/queues/withdrawals", "queues:read"),
  rule("GET", "/kyc", "queues:read"),
  rule("GET", "/queues/kyc", "queues:read"),
  rule("GET", "/sponsors", "queues:read"),
  rule("GET", "/sponsors/:id", "queues:read"),
  rule("GET", "/campaigns", "queues:read"),
  rule("GET", "/campaigns/:id", "queues:read"),
  rule("GET", "/users", "queues:read"),
  rule("GET", "/users/:id", "queues:read"),
];

/** Strip the admin mount prefix; null when the path is not an admin path. */
export function normalizeAdminPath(path: string): string | null {
  if (path === "/api/admin") return "/";
  if (path.startsWith("/api/admin/")) return path.slice("/api/admin".length);
  if (path === "/admin") return "/";
  if (path.startsWith("/admin/")) return path.slice("/admin".length);
  return null;
}

/**
 * Scope an agent token needs for this request, or null when the route is
 * not agent-reachable at all (default deny).
 */
export function requiredAgentScope(method: string, path: string): AgentScope | null {
  const normalized = normalizeAdminPath(path);
  if (normalized === null) return null;
  for (const entry of AGENT_ALLOWLIST) {
    if (entry.method === method && entry.pattern.test(normalized)) return entry.scope;
  }
  return null;
}
