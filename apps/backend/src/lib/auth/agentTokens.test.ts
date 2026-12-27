import { describe, expect, it } from "vitest";
import {
  AGENT_SCOPES,
  agentTokenHashMatches,
  generateAgentToken,
  hashAgentToken,
  isAgentToken,
  normalizeAdminPath,
  parseAgentTokenCreate,
  requiredAgentScope,
} from "./agentTokens";
import { auditActor, actorAdminId } from "@/lib/audit";
import { scrubString } from "@/lib/logger";

describe("agent token format + hashing", () => {
  it("mints rfa_ + 32 random bytes base64url, unique per call", () => {
    const a = generateAgentToken();
    const b = generateAgentToken();
    expect(a).toMatch(/^rfa_[A-Za-z0-9_-]{43}$/);
    expect(a).not.toBe(b);
    expect(isAgentToken(a)).toBe(true);
    expect(isAgentToken("eyJhbGciOiJIUzI1NiJ9.x.y")).toBe(false);
  });

  it("stores only the sha256 hash; match is exact", () => {
    const raw = generateAgentToken();
    const hash = hashAgentToken(raw);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toContain(raw);
    expect(agentTokenHashMatches(hash, raw)).toBe(true);
    expect(agentTokenHashMatches(hash, generateAgentToken())).toBe(false);
    expect(agentTokenHashMatches("zz", raw)).toBe(false);
  });

  it("raw tokens are scrubbed from log strings", () => {
    const raw = generateAgentToken();
    expect(scrubString(`auth failed for ${raw} ok`)).not.toContain(raw);
    expect(scrubString(`auth failed for ${raw} ok`)).toContain("<redacted>");
  });
});

describe("parseAgentTokenCreate", () => {
  it("accepts valid input, dedupes scopes, defaults no expiry", () => {
    const parsed = parseAgentTokenCreate({
      name: "  ops-agent ",
      scopes: ["items:write", "items:write", "queues:read"],
    });
    expect(parsed).toEqual({
      ok: true,
      value: { name: "ops-agent", scopes: ["items:write", "queues:read"], expiresInDays: null },
    });
    expect(
      parseAgentTokenCreate({ name: "x", scopes: [...AGENT_SCOPES], expiresInDays: 30 }),
    ).toMatchObject({ ok: true, value: { expiresInDays: 30 } });
    expect(
      parseAgentTokenCreate({ name: "x", scopes: ["items:write"], expiresInDays: null }),
    ).toMatchObject({ ok: true, value: { expiresInDays: null } });
  });

  it("rejects bad name/scopes/expiry", () => {
    for (const body of [
      { name: "", scopes: ["items:write"] },
      { name: "   ", scopes: ["items:write"] },
      { name: "x".repeat(81), scopes: ["items:write"] },
      { scopes: ["items:write"] },
    ]) {
      expect(parseAgentTokenCreate(body)).toMatchObject({
        ok: false,
        error: "invalid_agent_token_name",
      });
    }
    for (const body of [
      { name: "x", scopes: [] },
      { name: "x", scopes: ["admin"] },
      { name: "x", scopes: ["items:write", "money:write"] },
      { name: "x", scopes: "items:write" },
      { name: "x" },
    ]) {
      expect(parseAgentTokenCreate(body)).toMatchObject({
        ok: false,
        error: "invalid_agent_token_scopes",
      });
    }
    for (const days of [0, -1, 366, 1.5, "30"]) {
      expect(
        parseAgentTokenCreate({ name: "x", scopes: ["items:write"], expiresInDays: days }),
      ).toMatchObject({ ok: false, error: "invalid_agent_token_expiry" });
    }
  });
});

describe("agent allowlist (default deny)", () => {
  const id = "123e4567-e89b-12d3-a456-426614174000";

  it("maps allowed routes to scopes on both mounts", () => {
    const cases: [string, string, string][] = [
      ["GET", "/api/admin/items", "items:write"],
      ["POST", "/admin/items", "items:write"],
      ["PUT", `/api/admin/items/${id}`, "items:write"],
      ["PATCH", `/api/admin/items/${id}/pause`, "items:write"],
      ["PATCH", `/admin/items/${id}/featured`, "items:write"],
      ["POST", `/api/admin/items/${id}/clone`, "items:write"],
      ["POST", `/api/admin/items/${id}/pause`, "items:write"],
      ["POST", `/api/admin/items/${id}/resume`, "items:write"],
      ["POST", `/api/admin/items/${id}/end`, "items:write"],
      ["GET", "/api/admin/settings", "settings:write"],
      ["PUT", "/admin/settings", "settings:write"],
      ["PUT", "/api/admin/settings/payment-config", "settings:write"],
      ["PUT", "/api/admin/settings/sponsor-economics", "settings:write"],
      ["GET", "/api/admin/stats", "reports:read"],
      ["GET", "/admin/stats/timeseries", "reports:read"],
      ["GET", "/api/admin/stats/audit-log", "reports:read"],
      ["GET", "/api/admin/audit", "reports:read"],
      ["GET", "/admin/outbox", "reports:read"],
      ["GET", "/api/admin/export/users.csv", "reports:read"],
      ["GET", "/api/admin/topups", "queues:read"],
      ["GET", "/admin/queues/topups", "queues:read"],
      ["GET", "/api/admin/withdrawals", "queues:read"],
      ["GET", "/admin/queues/kyc", "queues:read"],
      ["GET", "/api/admin/sponsors", "queues:read"],
      ["GET", `/api/admin/sponsors/${id}`, "queues:read"],
      ["GET", "/api/admin/campaigns", "queues:read"],
      ["GET", `/admin/campaigns/${id}`, "queues:read"],
      ["GET", "/api/admin/users", "queues:read"],
      ["GET", "/api/admin/users/123456789", "queues:read"],
    ];
    for (const [method, path, scope] of cases) {
      expect(requiredAgentScope(method, path), `${method} ${path}`).toBe(scope);
    }
  });

  it("denies money/approval/ban/broadcast/token routes for every scope", () => {
    const denied: [string, string][] = [
      ["POST", `/api/admin/topups/${id}/approve`],
      ["POST", `/api/admin/topups/${id}/reject`],
      ["POST", `/admin/queues/topups/${id}/approve`],
      ["POST", `/api/admin/withdrawals/${id}/approve`],
      ["POST", `/api/admin/withdrawals/${id}/reject`],
      ["POST", `/api/admin/kyc/${id}/approve`],
      ["POST", `/api/admin/kyc/${id}/reject`],
      ["POST", `/api/admin/campaigns/${id}/escrow/confirm`],
      ["POST", `/api/admin/campaigns/${id}/escrow/reject`],
      ["POST", `/api/admin/campaigns/${id}/void`],
      ["POST", `/api/admin/campaigns/${id}/release-share`],
      ["POST", `/api/admin/campaigns/${id}/approve`],
      ["POST", `/api/admin/campaigns/${id}/reject`],
      ["POST", `/api/admin/campaigns/${id}/end`],
      ["POST", `/api/admin/sponsors/${id}/approve`],
      ["POST", `/api/admin/sponsors/${id}/reject`],
      ["POST", `/api/admin/sponsors/${id}/ban`],
      ["POST", `/api/admin/sponsors/${id}/unban`],
      ["POST", `/api/admin/users/${id}/adjust-balance`],
      ["POST", `/api/admin/users/${id}/ban`],
      ["POST", "/api/admin/broadcast"],
      ["POST", `/api/admin/outbox/${id}/requeue`],
      ["DELETE", `/api/admin/items/${id}`],
      ["POST", "/api/admin/agent-tokens"],
      ["GET", "/api/admin/agent-tokens"],
      ["DELETE", `/api/admin/agent-tokens/${id}`],
      ["GET", "/admin/agent-tokens"],
      ["POST", "/api/admin/auth/login"],
      ["POST", "/api/admin/auth/setup"],
      ["GET", "/api/admin/auth/me"],
      ["GET", "/api/items"],
      ["POST", "/api/wallet/topup"],
      ["GET", "/healthz"],
    ];
    for (const [method, path] of denied) {
      expect(requiredAgentScope(method, path), `${method} ${path}`).toBeNull();
    }
  });

  it("normalises mount prefixes only", () => {
    expect(normalizeAdminPath("/api/admin/items")).toBe("/items");
    expect(normalizeAdminPath("/admin/items")).toBe("/items");
    expect(normalizeAdminPath("/api/admin")).toBe("/");
    expect(normalizeAdminPath("/api/items")).toBeNull();
    expect(normalizeAdminPath("/administrator/items")).toBeNull();
  });
});

describe("audit actor attribution", () => {
  it("agent -> admin_id null, actor agent/name/id; admin -> admin_id", () => {
    expect(
      auditActor({ type: "agent", tokenId: "tok-1", name: "ops", scopes: ["items:write"] }),
    ).toEqual({ adminId: null, actorType: "agent", actorId: "tok-1", actorName: "ops" });
    expect(auditActor({ type: "admin", adminId: "adm-1", username: "joe" })).toEqual({
      adminId: "adm-1",
      actorType: "admin",
      actorId: "adm-1",
      actorName: "joe",
    });
    expect(auditActor(undefined).actorType).toBe("system");
    expect(actorAdminId({ type: "agent", tokenId: "t", name: "n", scopes: [] })).toBeNull();
    expect(actorAdminId({ type: "admin", adminId: "a", username: "u" })).toBe("a");
  });
});
