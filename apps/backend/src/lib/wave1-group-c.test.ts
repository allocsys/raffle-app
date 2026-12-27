// Wave-1 group C pure tests (items 6, 10, 11, 14): rate-limiter eviction +
// Retry-After, trusted-proxy IP resolution, pool env parsing, display-cache
// TTL/invalidation/ETag + HTTP cache headers, upsert cache key.
import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import type { Env } from "@/lib/env";
import {
  RateLimiter,
  proxyTrustFromEnv,
  rateLimitKeyHash,
  resolveClientIp,
} from "./auth/rateLimit";
import { parsePoolMax } from "./db/client";
import { sharedTtlCache } from "./ttlCache";
import {
  PAYMENT_CONFIG_CACHE_KEY,
  PAYMENT_CONFIG_CACHE_TTL_MS,
  RATE_CACHE_KEY,
  RATE_CACHE_TTL_MS,
  WINNERS_CACHE_TTL_MS,
  etagForBody,
  invalidateSettingsDisplayCache,
  invalidateWinnersCache,
  jsonWithEtag,
} from "./displayCache";
import { defaultNoStore } from "@/api/middleware/cacheControl";
import { rateLimit } from "@/api/middleware/rateLimit";
import { upsertCacheKey } from "./users/upsert";

describe("RateLimiter (item 6)", () => {
  it("reports retryAfterSeconds from the oldest in-window hit", () => {
    const rl = new RateLimiter(2, 60_000);
    expect(rl.check("k", 0)).toMatchObject({ allowed: true, remaining: 1 });
    expect(rl.check("k", 10_000)).toMatchObject({ allowed: true, remaining: 0 });
    const blocked = rl.check("k", 15_000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBe(45); // first hit expires at 60s
    expect(rl.check("k", 60_001).allowed).toBe(true);
  });

  it("evicts oldest keys at the cap instead of clear()-all", () => {
    const rl = new RateLimiter(1, 60_000, 3);
    rl.check("a", 0);
    rl.check("b", 1);
    rl.check("c", 2);
    expect(rl.size).toBe(3);
    rl.check("d", 3); // over cap: only the oldest key goes
    expect(rl.size).toBe(3);
    // b/c/d budgets survive (a clear()-all would have reset them)
    expect(rl.check("b", 4).allowed).toBe(false);
    expect(rl.check("c", 4).allowed).toBe(false);
    expect(rl.check("d", 4).allowed).toBe(false);
    // a was evicted, so it starts fresh
    expect(rl.check("a", 5).allowed).toBe(true);
  });

  it("evicts expired keys before live ones", () => {
    const rl = new RateLimiter(1, 1_000, 2);
    rl.check("old", 0);
    rl.check("live", 900);
    rl.check("new", 1_500); // old expired at 1000; live still in window
    expect(rl.size).toBe(2);
    expect(rl.check("live", 1_600).allowed).toBe(false);
  });
});

describe("trusted-proxy client IP (item 6)", () => {
  const headers = (init: Record<string, string>) => new Headers(init);

  it("default (1 hop, Render): rightmost XFF entry, never the spoofed first", () => {
    const trust = proxyTrustFromEnv({});
    expect(trust).toEqual({ trustedProxyHops: 1, trustCloudflareIp: false });
    const ip = resolveClientIp({
      headers: headers({ "x-forwarded-for": "1.1.1.1, 2.2.2.2, 203.0.113.9" }),
      remoteAddress: "10.0.0.1",
      trust,
    });
    expect(ip).toBe("203.0.113.9");
  });

  it("2 hops: entry vouched for by both trusted proxies", () => {
    const ip = resolveClientIp({
      headers: headers({ "x-forwarded-for": "1.1.1.1, 203.0.113.9, 172.16.0.5" }),
      remoteAddress: "10.0.0.1",
      trust: { trustedProxyHops: 2, trustCloudflareIp: false },
    });
    expect(ip).toBe("203.0.113.9");
  });

  it("0 hops: socket address only, XFF ignored", () => {
    const ip = resolveClientIp({
      headers: headers({ "x-forwarded-for": "203.0.113.9" }),
      remoteAddress: "192.0.2.7",
      trust: { trustedProxyHops: 0, trustCloudflareIp: false },
    });
    expect(ip).toBe("192.0.2.7");
  });

  it("cf-connecting-ip only when explicitly trusted", () => {
    const h = headers({
      "cf-connecting-ip": "198.51.100.4",
      "x-forwarded-for": "203.0.113.9",
    });
    expect(
      resolveClientIp({ headers: h, remoteAddress: "10.0.0.1", trust: proxyTrustFromEnv({}) }),
    ).toBe("203.0.113.9");
    expect(
      resolveClientIp({
        headers: h,
        remoteAddress: "10.0.0.1",
        trust: proxyTrustFromEnv({ TRUST_CLOUDFLARE_IP: "1" }),
      }),
    ).toBe("198.51.100.4");
  });

  it("falls back to socket/unknown on short or garbage chains", () => {
    const trust = { trustedProxyHops: 2, trustCloudflareIp: false };
    expect(
      resolveClientIp({
        headers: headers({ "x-forwarded-for": "203.0.113.9" }),
        remoteAddress: "192.0.2.7",
        trust,
      }),
    ).toBe("192.0.2.7");
    expect(
      resolveClientIp({
        headers: headers({ "x-forwarded-for": "not-an-ip" }),
        remoteAddress: null,
        trust: { trustedProxyHops: 1, trustCloudflareIp: false },
      }),
    ).toBe("unknown");
  });

  it("env parsing clamps and defaults", () => {
    expect(proxyTrustFromEnv({ TRUSTED_PROXY_HOPS: "0" }).trustedProxyHops).toBe(0);
    expect(proxyTrustFromEnv({ TRUSTED_PROXY_HOPS: "99" }).trustedProxyHops).toBe(10);
    expect(proxyTrustFromEnv({ TRUSTED_PROXY_HOPS: "junk" }).trustedProxyHops).toBe(1);
    expect(proxyTrustFromEnv({ TRUST_CLOUDFLARE_IP: "true" }).trustCloudflareIp).toBe(true);
  });

  it("persisted keys are hashed, scope-separated", () => {
    const a = rateLimitKeyHash("admin-login", "admin-login:203.0.113.9");
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).not.toContain("203.0.113.9");
    expect(rateLimitKeyHash("admin-setup", "admin-login:203.0.113.9")).not.toBe(a);
  });
});

describe("pool env (item 10)", () => {
  it("DB_POOL_MAX defaults to 5 and clamps 1..20", () => {
    expect(parsePoolMax(undefined)).toBe(5);
    expect(parsePoolMax("")).toBe(5);
    expect(parsePoolMax("junk")).toBe(5);
    expect(parsePoolMax("3")).toBe(3);
    expect(parsePoolMax("0")).toBe(1);
    expect(parsePoolMax("100")).toBe(20);
  });
});

describe("display cache (item 14)", () => {
  it("TTLs respect the plan ceilings", () => {
    expect(PAYMENT_CONFIG_CACHE_TTL_MS).toBeLessThanOrEqual(30_000);
    expect(RATE_CACHE_TTL_MS).toBeGreaterThanOrEqual(30_000);
    expect(RATE_CACHE_TTL_MS).toBeLessThanOrEqual(60_000);
    expect(WINNERS_CACHE_TTL_MS).toBeGreaterThanOrEqual(15_000);
    expect(WINNERS_CACHE_TTL_MS).toBeLessThanOrEqual(30_000);
  });

  it("settings invalidation drops rate + payment-config, winners separate", async () => {
    let loads = 0;
    const load = async () => ++loads;
    await sharedTtlCache.getOrLoad(RATE_CACHE_KEY, 60_000, load);
    await sharedTtlCache.getOrLoad(PAYMENT_CONFIG_CACHE_KEY, 60_000, load);
    await sharedTtlCache.getOrLoad("display:winners:20:", 60_000, load);
    expect(loads).toBe(3);
    invalidateSettingsDisplayCache();
    await sharedTtlCache.getOrLoad(RATE_CACHE_KEY, 60_000, load);
    await sharedTtlCache.getOrLoad(PAYMENT_CONFIG_CACHE_KEY, 60_000, load);
    await sharedTtlCache.getOrLoad("display:winners:20:", 60_000, load);
    expect(loads).toBe(5); // winners survived settings invalidation
    invalidateWinnersCache();
    await sharedTtlCache.getOrLoad("display:winners:20:", 60_000, load);
    expect(loads).toBe(6);
    sharedTtlCache.invalidate("display:");
  });

  it("ETag is stable per body and If-None-Match yields 304", async () => {
    const body = { paymentInstructions: { bank_transfer: "x" } };
    expect(etagForBody(body)).toBe(etagForBody({ ...body }));
    const app = new Hono<{ Bindings: Env }>();
    app.get("/cfg", (c) =>
      jsonWithEtag(c, body, "public, max-age=30, stale-while-revalidate=60"),
    );
    const first = await app.request("/cfg");
    expect(first.status).toBe(200);
    expect(first.headers.get("Cache-Control")).toContain("public, max-age=30");
    const etag = first.headers.get("ETag");
    expect(etag).toBeTruthy();
    const second = await app.request("/cfg", { headers: { "If-None-Match": etag! } });
    expect(second.status).toBe(304);
    expect(await second.text()).toBe("");
    const stale = await app.request("/cfg", { headers: { "If-None-Match": 'W/"nope"' } });
    expect(stale.status).toBe(200);
  });

  it("default no-store, explicit cache contract preserved", async () => {
    const app = new Hono<{ Bindings: Env }>();
    app.use("*", defaultNoStore());
    app.get("/wallet", (c) => c.json({ balanceUsd: 1 }));
    app.get("/cfg", (c) => jsonWithEtag(c, { ok: true }, "public, max-age=30"));
    expect((await app.request("/wallet")).headers.get("Cache-Control")).toBe("no-store");
    expect((await app.request("/cfg")).headers.get("Cache-Control")).toBe(
      "public, max-age=30",
    );
  });
});

describe("429 contract (item 6)", () => {
  it("middleware returns Retry-After header + retryAfterSeconds body", async () => {
    const app = new Hono<{ Bindings: Env }>();
    const limiter = new RateLimiter(1, 60_000);
    app.get(
      "/x",
      rateLimit({ scope: "test", limiter, key: "ip" }),
      (c) => c.json({ ok: true }),
    );
    const env = { TRUSTED_PROXY_HOPS: "1" } as Env;
    const init = { headers: { "x-forwarded-for": "1.1.1.1, 203.0.113.9" } };
    expect((await app.request("/x", init, env)).status).toBe(200);
    // Same rightmost IP behind a different spoofed prefix: still limited.
    const blocked = await app.request(
      "/x",
      { headers: { "x-forwarded-for": "9.9.9.9, 203.0.113.9" } },
      env,
    );
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("Retry-After"))).toBeGreaterThan(0);
    const body = (await blocked.json()) as { error: string; retryAfterSeconds: number };
    expect(body.error).toBe("rate_limited");
    expect(body.retryAfterSeconds).toBe(Number(blocked.headers.get("Retry-After")));
    // A different real client is unaffected.
    expect(
      (await app.request("/x", { headers: { "x-forwarded-for": "203.0.113.10" } }, env))
        .status,
    ).toBe(200);
  });
});

describe("upsert cache key (item 14)", () => {
  it("covers name and language, not just id+username", () => {
    const base = { id: 7, username: "u", first_name: "A", last_name: "B", language_code: "en" };
    expect(upsertCacheKey(base)).not.toBe(upsertCacheKey({ ...base, first_name: "C" }));
    expect(upsertCacheKey(base)).not.toBe(upsertCacheKey({ ...base, language_code: "fa" }));
    expect(upsertCacheKey(base)).not.toBe(upsertCacheKey({ ...base, last_name: undefined }));
    expect(upsertCacheKey(base)).toBe(upsertCacheKey({ ...base }));
  });
});
