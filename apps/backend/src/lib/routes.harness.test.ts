// Route-level tests through the real app (item 17 harness), DB-free paths:
// health, error envelope, auth gates, limits, CORS. Authenticated route
// tests (auth upserts the user row) live in the Postgres integration
// suite, wave2-group-c.integration.test.ts.
import { describe, expect, it } from "vitest";
import { jsonInit, makeTestEnv, request } from "@/test/routeHarness";

const env = makeTestEnv();

describe("route harness: health + envelope", () => {
  it("GET /healthz is plain ok with a request id", async () => {
    const res = await request(env, "/healthz");
    expect(res.status).toBe(200);
    expect(res.text).toBe("ok");
    expect(res.headers.get("x-request-id")).toBeTruthy();
  });

  it("unknown route is a JSON 404 envelope with message + requestId", async () => {
    const res = await request(env, "/api/definitely-not-a-route");
    expect(res.status).toBe(404);
    expect(res.json).toMatchObject({ error: "not_found" });
    expect(typeof res.json.message).toBe("string");
    expect(typeof res.json.requestId).toBe("string");
  });

  it("GET /readyz public body is minimal (status + requestId only)", async () => {
    const res = await request(env, "/readyz");
    // DB is unreachable in this env, so readiness must fail closed.
    expect(res.status).toBe(503);
    expect(Object.keys(res.json).sort()).toEqual(["requestId", "status"]);
    expect(res.json.status).toBe("degraded");
  });
});

describe("route harness: auth gates", () => {
  it("wallet without auth is 401 envelope", async () => {
    const res = await request(env, "/api/wallet");
    expect(res.status).toBe(401);
    expect(res.json.error).toBeTruthy();
    expect(typeof res.json.requestId).toBe("string");
  });

  it("admin queues without a token are 401", async () => {
    const res = await request(env, "/api/admin/topups");
    expect(res.status).toBe(401);
  });

  it("garbage session token is 401, not 500", async () => {
    const res = await request(env, "/api/wallet", {
      headers: { Authorization: "Bearer not-a-token" },
    });
    expect(res.status).toBe(401);
    expect(res.json.error).toBe("invalid_or_expired_session");
  });
});

describe("route harness: limits + CORS", () => {
  it("oversized body is 413 envelope", async () => {
    const res = await request(env, "/api/wallet/topup", jsonInit({ pad: "x".repeat(70 * 1024) }));
    expect(res.status).toBe(413);
    expect(res.json.error).toBe("payload_too_large");
  });

  it("CORS preflight from the miniapp origin is allowed", async () => {
    const res = await request(env, "/api/wallet", {
      method: "OPTIONS",
      headers: {
        Origin: "https://app.example.com",
        "Access-Control-Request-Method": "GET",
      },
    });
    expect(res.status).toBeLessThan(300);
    expect(res.headers.get("access-control-allow-origin")).toBe("https://app.example.com");
  });
});
