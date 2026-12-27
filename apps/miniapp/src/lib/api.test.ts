import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiFetch, parseExpiresAt, resetSessionForTests } from "./api";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("apiFetch session auth", () => {
  beforeEach(() => {
    resetSessionForTests();
    (window as unknown as { Telegram?: unknown }).Telegram = { WebApp: { initData: "auth_date=1&hash=x", initDataUnsafe: { start_param: "ref_ABC" } } };
  });
  afterEach(() => {
    vi.restoreAllMocks();
    delete (window as unknown as { Telegram?: unknown }).Telegram;
  });

  it("exchanges initData for a Bearer token on writes and reuses it", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ token: "tok-1", expiresAt: new Date(Date.now() + 3600_000).toISOString() }),
      )
      .mockResolvedValue(jsonResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);

    await apiFetch("/api/items/1/tickets", {
      method: "POST",
      body: { quantity: 1 },
      headers: { "Idempotency-Key": "key-1" },
    });
    await apiFetch("/api/watchlist/1", { method: "POST" });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    const [sessionUrl, sessionInit] = fetchMock.mock.calls[0];
    expect(String(sessionUrl)).toContain("/api/auth/session");
    expect(JSON.parse(sessionInit.body)).toEqual({ initData: "auth_date=1&hash=x", startParam: "ref_ABC" });
    expect(fetchMock.mock.calls[1][1].headers.Authorization).toBe("Bearer tok-1");
    expect(fetchMock.mock.calls[1][1].headers["Idempotency-Key"]).toBe("key-1");
    expect(fetchMock.mock.calls[2][1].headers.Authorization).toBe("Bearer tok-1");
  });

  it("re-exchanges once on 401 and retries with the same Idempotency-Key", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ token: "old", expiresAt: Date.now() + 3600_000 }))
      .mockResolvedValueOnce(jsonResponse({ error: "unauthorized" }, 401))
      .mockResolvedValueOnce(jsonResponse({ token: "new", expiresAt: Date.now() + 3600_000 }))
      .mockResolvedValueOnce(jsonResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);

    const res = await apiFetch("/api/items/1/tickets", {
      method: "POST",
      body: { quantity: 2 },
      headers: { "Idempotency-Key": "stable-key" },
    });
    expect(res.ok).toBe(true);
    expect(fetchMock.mock.calls[1][1].headers["Idempotency-Key"]).toBe("stable-key");
    expect(fetchMock.mock.calls[3][1].headers["Idempotency-Key"]).toBe("stable-key");
    expect(fetchMock.mock.calls[3][1].headers.Authorization).toBe("Bearer new");
  });

  it("falls back to tma header when the session endpoint is not deployed yet", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ error: "not_found" }, 404))
      .mockResolvedValue(jsonResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);

    await apiFetch("/api/watchlist/1", { method: "POST" });
    await apiFetch("/api/watchlist/2", { method: "POST" });

    // Session probed once, then legacy header used.
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[1][1].headers.Authorization).toBe("tma auth_date=1&hash=x");
    expect(fetchMock.mock.calls[2][1].headers.Authorization).toBe("tma auth_date=1&hash=x");
  });

  it("auth-required reads use the Bearer session", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ token: "tok-r", expiresAt: Date.now() + 3600_000, user: { id: 1 } }))
      .mockResolvedValue(jsonResponse({ winners: [] }));
    vi.stubGlobal("fetch", fetchMock);
    await apiFetch("/api/winners");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][1].headers.Authorization).toBe("Bearer tok-r");
  });

  it("buy body carries idempotencyKey alongside the header", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ token: "tok-b", expiresAt: Date.now() + 3600_000 }))
      .mockResolvedValue(jsonResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    await apiFetch("/api/items/9/tickets", {
      method: "POST",
      body: { quantity: 3, idempotencyKey: "attempt-1" },
      headers: { "Idempotency-Key": "attempt-1" },
    });
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({
      quantity: 3,
      idempotencyKey: "attempt-1",
    });
    expect(fetchMock.mock.calls[1][1].headers["Idempotency-Key"]).toBe("attempt-1");
  });
});

describe("parseExpiresAt", () => {
  it("handles ISO, ms, and seconds", () => {
    const ms = Date.now() + 60_000;
    expect(parseExpiresAt(new Date(ms).toISOString())).toBe(ms);
    expect(parseExpiresAt(ms)).toBe(ms);
    expect(parseExpiresAt(Math.floor(ms / 1000))).toBe(Math.floor(ms / 1000) * 1000);
  });
});
