// Items 15/20/21/27 (wave-2 group A): logger redaction, error envelope,
// env validation, readiness gating.
import { describe, expect, it, vi, afterEach } from "vitest";
import { Hono } from "hono";
import { redactPath, scrubFields, scrubString, reportError, flushErrorReports } from "@/lib/logger";
import {
  errorBody,
  errorEnvelope,
  ERROR_CODES,
  RouteError,
  routeErrorResponse,
} from "@/lib/errors";
import { requestLogger } from "@/lib/logging";
import { parsePort, validateEnv } from "@/lib/env";
import type { Env } from "@/lib/env";
import type { AppEnv } from "@/lib/appEnv";
import { app } from "@/index";
import { resetReadinessCache } from "@/api/routes/health";

const testEnv: Env = {
  DATABASE_URL: "postgres://127.0.0.1:1/raffle",
  MINIAPP_ORIGIN: "https://app.example.com",
  ADMIN_ORIGIN: "https://app.example.com",
  BOT_TOKEN: "123456789:" + "A".repeat(35),
  ADMIN_JWT_SECRET: "x".repeat(40),
  INTERNAL_HEALTH_TOKEN: "internal-token-123456",
};

afterEach(() => vi.restoreAllMocks());

describe("logger redaction (item 15)", () => {
  it("redacts uuid/numeric/opaque path segments, keeps route shape", () => {
    expect(redactPath("/api/items/550e8400-e29b-41d4-a716-446655440000/tickets")).toBe(
      "/api/items/:id/tickets",
    );
    expect(redactPath("/api/users/123456789/wallet")).toBe("/api/users/:id/wallet");
    expect(redactPath("/api/referral/AbCdEfGhIjKlMnOpQrStUv")).toBe("/api/referral/:id");
    expect(redactPath("/api/items?telegramId=123")).toBe("/api/items");
    expect(redactPath("/readyz")).toBe("/readyz");
  });

  it("drops sensitive keys and scrubs tokens/query strings", () => {
    const out = scrubFields({
      requestId: "abc",
      botToken: "123456789:" + "A".repeat(35),
      email: "a@example.com",
      nested: { password: "hunter2", ok: 1 },
      note: "see https://x.test/cb?secret=abc123&ok=1",
    });
    expect(out).toEqual({
      requestId: "abc",
      nested: { ok: 1 },
      note: "see https://x.test/cb?secret=<redacted>&ok=<redacted>",
    });
    expect(scrubString("token " + "A".repeat(40))).toBe("token <redacted>");
  });

  it("reportError POSTs scrubbed payload to ERROR_WEBHOOK_URL, never throws", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response("ok"));
    vi.stubGlobal("fetch", fetchMock);
    reportError(
      new Error("boom"),
      { msg: "test_error", requestId: "r1", botToken: "nope" },
      {
        ERROR_WEBHOOK_URL: "https://hooks.example.com/alert",
      },
    );
    await flushErrorReports();
    expect(fetchMock).toHaveBeenCalledOnce();
    const body = JSON.parse(String(fetchMock.mock.calls[0]![1]?.body));
    expect(body).toMatchObject({ level: "error", msg: "test_error", requestId: "r1" });
    expect(body.botToken).toBeUndefined();
    vi.unstubAllGlobals();
  });
});

describe("error envelope (item 20)", () => {
  it("preserves code + top-level extras, mirrors extras under details", () => {
    const body = errorBody("rate_limited", "req-1", {
      retryAfterSeconds: 30,
      message: "Too many requests. Retry after 30 seconds.",
    });
    expect(body.error).toBe("rate_limited");
    expect(body.retryAfterSeconds).toBe(30);
    expect(body.message).toContain("Too many");
    expect(body.requestId).toBe("req-1");
    expect(body.details).toEqual({ retryAfterSeconds: 30 });
  });

  it("adds catalogue/humanised message and omits empty details", () => {
    expect(errorBody("insufficient_balance", "r")).toMatchObject({
      error: "insufficient_balance",
      message: "Insufficient balance.",
      requestId: "r",
    });
    expect(errorBody("insufficient_balance", "r").details).toBeUndefined();
    expect(errorBody("some_new_code", "r").message).toBe("Some new code.");
    expect(ERROR_CODES).toContain("insufficient_balance");
    expect(new Set(ERROR_CODES).size).toBe(ERROR_CODES.length);
  });

  it("middleware normalises route errors and keeps extras; success untouched", async () => {
    const mini = new Hono<AppEnv>();
    mini.use("*", requestLogger());
    mini.use("*", errorEnvelope());
    mini.get("/limited", (c) => c.json({ error: "rate_limited", retryAfterSeconds: 5 }, 429));
    mini.get("/ok", (c) => c.json({ ok: true }));
    mini.get("/boom", () => {
      throw new Error("kaboom");
    });
    mini.onError((_err, c) => c.json({ error: "internal_error" }, 500));

    const limited = await mini.request("/limited", {}, testEnv);
    const limitedBody = await limited.json();
    expect(limited.status).toBe(429);
    expect(limitedBody.error).toBe("rate_limited");
    expect(limitedBody.retryAfterSeconds).toBe(5);
    expect(limitedBody.details).toEqual({ retryAfterSeconds: 5 });
    expect(limitedBody.requestId).toBe(limited.headers.get("X-Request-Id"));
    expect(limitedBody.message).toBeTruthy();

    const ok = await mini.request("/ok", {}, testEnv);
    expect(await ok.json()).toEqual({ ok: true });

    const boom = await mini.request("/boom", {}, testEnv);
    const boomBody = await boom.json();
    expect(boom.status).toBe(500);
    expect(boomBody).toMatchObject({ error: "internal_error" });
    expect(boomBody.requestId).toBeTruthy();
    expect(boomBody.message).toBeTruthy();
  });

  it("real app 404 carries the envelope and honours a safe client request id", async () => {
    const res = await app.request(
      "/no-such-route",
      { headers: { "X-Request-Id": "client-req-123" } },
      testEnv,
    );
    expect(res.status).toBe(404);
    expect(res.headers.get("X-Request-Id")).toBe("client-req-123");
    expect(await res.json()).toMatchObject({
      error: "not_found",
      requestId: "client-req-123",
    });
  });

  it("RouteError limit extras stay top-level and mirror under details", async () => {
    const mini = new Hono<AppEnv>();
    mini.use("*", requestLogger());
    mini.get("/", (c) =>
      routeErrorResponse(
        c,
        new RouteError(403, "daily_ticket_spend_limit_exceeded", {
          error: "daily_ticket_spend_limit_exceeded",
          limitUsd: 100,
          usedTodayUsd: 90,
          remainingUsd: 10,
          resetsAt: "2026-12-28T00:00:00.000Z",
        }),
      ),
    );
    const res = await mini.request("/", {}, testEnv);
    const body = await res.json();
    expect(body.limitUsd).toBe(100);
    expect(body.details.limitUsd).toBe(100);
    expect(body.message).toBeTruthy();
    expect(body.requestId).toBeTruthy();
  });
});

describe("env validation (item 21)", () => {
  const renderLike = {
    NODE_ENV: "production",
    DATABASE_URL: "postgres://user:pass@host:5432/raffle",
    MINIAPP_ORIGIN: "https://raffle-app-8uts.onrender.com",
    ADMIN_ORIGIN: "https://raffle-app-8uts.onrender.com",
    BOT_USERNAME: "MadRafflebot",
    BOT_TOKEN: "123456789:" + "A".repeat(35),
    ADMIN_JWT_SECRET: "s".repeat(48),
    TELEGRAM_WEBHOOK_SECRET: "w".repeat(32),
  };

  it("current Render-shaped env boots clean", () => {
    const { env, warnings } = validateEnv(renderLike);
    expect(warnings).toEqual([]);
    expect(env.MINIAPP_ORIGIN).toBe("https://raffle-app-8uts.onrender.com");
  });

  it("short JWT / missing webhook secret warn, never brick", () => {
    const { warnings } = validateEnv({
      ...renderLike,
      ADMIN_JWT_SECRET: "short",
      TELEGRAM_WEBHOOK_SECRET: undefined,
    });
    expect(warnings.join(" ")).toMatch(/ADMIN_JWT_SECRET is shorter than 32/);
    expect(warnings.join(" ")).toMatch(/TELEGRAM_WEBHOOK_SECRET is not set/);
  });

  it("fails only on truly unsafe config", () => {
    expect(() => validateEnv({ ...renderLike, DATABASE_URL: undefined })).toThrow(/DATABASE_URL/);
    expect(() => validateEnv({ ...renderLike, DATABASE_URL: "mysql://x" })).toThrow(/postgres/);
    expect(() => validateEnv({ ...renderLike, MINIAPP_ORIGIN: undefined })).toThrow(
      /MINIAPP_ORIGIN is required in production/,
    );
    expect(() => validateEnv({ ...renderLike, ADMIN_ORIGIN: "http://evil.example.com" })).toThrow(
      /https/,
    );
    // Dev defaults still work without origins.
    expect(
      validateEnv({
        DATABASE_URL: renderLike.DATABASE_URL,
        BOT_TOKEN: renderLike.BOT_TOKEN,
        ADMIN_JWT_SECRET: renderLike.ADMIN_JWT_SECRET,
      }).env.MINIAPP_ORIGIN,
    ).toBe("http://localhost:5173");
  });

  it("strips trailing slash from origins and validates PORT", () => {
    expect(
      validateEnv({ ...renderLike, MINIAPP_ORIGIN: "https://x.example.com/" }).env.MINIAPP_ORIGIN,
    ).toBe("https://x.example.com");
    expect(parsePort(undefined)).toBe(10000);
    expect(parsePort("8080")).toBe(8080);
    expect(() => parsePort("abc")).toThrow(/PORT/);
    expect(() => parsePort("70000")).toThrow(/PORT/);
    expect(() => parsePort("0")).toThrow(/PORT/);
  });
});

describe("readiness gating (items 15/21)", () => {
  it("public is minimal; detail needs internal token; missing webhook secret = not ready", async () => {
    resetReadinessCache();
    const pub = await app.request("/readyz?detail=1", {}, testEnv);
    const pubBody = await pub.json();
    expect(pub.status).toBe(503); // DB unreachable + no webhook secret
    expect(pubBody.status).toBe("degraded");
    expect(pubBody.checks).toBeUndefined();
    expect(pubBody.outbox).toBeUndefined();
    expect(pubBody.requestId).toBeTruthy();

    const wrong = await app.request(
      "/readyz?detail=1",
      { headers: { "X-Internal-Token": "wrong-token-value" } },
      testEnv,
    );
    expect((await wrong.json()).checks).toBeUndefined();

    const detail = await app.request(
      "/readyz?detail=1",
      { headers: { "X-Internal-Token": "internal-token-123456" } },
      testEnv,
    );
    const detailBody = await detail.json();
    expect(detail.status).toBe(503);
    expect(detailBody.checks.webhookSecretConfigured).toBe(false);
    expect(detailBody.checks.database).toBe("error");
    expect(detailBody).toHaveProperty("outbox");
    expect(detailBody).toHaveProperty("uptimeSeconds");
  });
});
