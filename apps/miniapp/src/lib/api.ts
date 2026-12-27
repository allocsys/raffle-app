// Fetch wrapper for the Mini App's calls to the backend Worker's /api/* routes.
//
// Auth model (26 Dec 2026 audit fix): Telegram `initData` is issued at Mini App
// launch and never refreshes, so sending it on every write meant writes started
// failing once the backend's short initData freshness window passed. Instead,
// the first write exchanges initData for a short-lived session token via
// POST /api/auth/session ({ initData, startParam? } -> { token, expiresAt, user })
// and sends `Authorization: Bearer <token>` (auth-required reads included). The token lives in memory only
// (never localStorage) and is re-exchanged when it expires or a write gets a
// 401. Reads keep using `Authorization: tma <initData>` as before.
//
// If the session endpoint does not exist yet (404/501 -- frontend deployed
// ahead of the backend), writes fall back to the old `tma` header so the app
// keeps working during rollout.

import { getInitData, getStartParam } from "@/lib/telegram";
import { KeyedCache, fetchWithTimeout } from "@/lib/queryCache";
import { resolveApiBaseUrl } from "@/lib/apiBase";

const API_BASE_URL = resolveApiBaseUrl(
  import.meta.env.VITE_API_BASE_URL as string | undefined,
); // validated at build time in vite.config.ts (item 21); "same-origin" -> ""

export interface ApiFetchOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  headers?: Record<string, string>;
  /** Set false for public no-auth endpoints (e.g. payment-config). */
  auth?: boolean;
  /** Abort after this many ms (default 20s; Render cold starts need headroom). */
  timeoutMs?: number;
  signal?: AbortSignal;
  /**
   * Opt-in TTL cache for safe reads only (plan NEVER-cache list: balance,
   * queues, notifications, watchlist, auth, draw outcome get no TTL).
   * Concurrent identical GETs always dedupe. Mutations invalidate all.
   */
  cacheTtlMs?: number;
  forceRefresh?: boolean;
}

const DEFAULT_TIMEOUT_MS = 20_000;
const responseCache = new KeyedCache<Response>((res) => res.clone());

/** Drop cached GETs (all, or one path prefix). Mutations call this. */
export function invalidateApiCache(prefix?: string): void {
  responseCache.invalidate(prefix);
}

interface Session {
  token: string;
  /** ms epoch */
  expiresAt: number;
}

let session: Session | null = null;
let sessionExchange: Promise<Session | null> | null = null;
// Set when the backend has no session endpoint yet (404/501); avoids probing
// it again on every write for the rest of this launch.
let sessionEndpointMissing = false;

/** Test-only: drop cached session state between cases. */
export function resetSessionForTests(): void {
  responseCache.invalidate();
  session = null;
  sessionExchange = null;
  sessionEndpointMissing = false;
}

/** Accepts an ISO timestamp, ms epoch, or seconds epoch. */
export function parseExpiresAt(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    // Seconds-since-epoch values are ~1e9, ms are ~1e12.
    return value < 1e11 ? value * 1000 : value;
  }
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) return parsed;
    const numeric = Number(value);
    if (Number.isFinite(numeric) && numeric > 0) return parseExpiresAt(numeric);
  }
  // Unknown shape: assume a conservative 5 minutes rather than never expiring.
  return Date.now() + 5 * 60 * 1000;
}

async function exchangeSession(): Promise<Session | null> {
  const initData = getInitData();
  if (!initData || sessionEndpointMissing) return null;
  if (session && session.expiresAt > Date.now() + 30_000) return session;
  if (sessionExchange) return sessionExchange;

  sessionExchange = (async () => {
    try {
      const res = await fetchWithTimeout(`${API_BASE_URL}/api/auth/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ initData, ...(getStartParam() ? { startParam: getStartParam() } : {}) }),
      }, DEFAULT_TIMEOUT_MS);
      if (res.status === 404 || res.status === 501) {
        sessionEndpointMissing = true;
        return null;
      }
      if (!res.ok) return null;
      const data = (await res.json().catch(() => null)) as
        | { token?: unknown; expiresAt?: unknown }
        | null;
      if (!data || typeof data.token !== "string" || !data.token) return null;
      session = { token: data.token, expiresAt: parseExpiresAt(data.expiresAt) };
      return session;
    } catch {
      return null;
    } finally {
      sessionExchange = null;
    }
  })();
  return sessionExchange;
}

async function buildHeaders(
  options: ApiFetchOptions,
  isWrite: boolean,
): Promise<Record<string, string>> {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.body !== undefined) headers["Content-Type"] = "application/json";

  // Bearer session for writes and auth-required reads alike (e.g.
  // /api/winners, /api/wallet/notifications). Public reads still work: with
  // no initData there is no exchange and no header is sent.
  void isWrite;
  if (options.auth === false) return headers;
  const active = await exchangeSession();
  if (active) {
    headers.Authorization = `Bearer ${active.token}`;
    return headers;
  }
  // No session (outside Telegram, or endpoint not deployed yet): fall back
  // to the legacy initData header so local dev / rollout still works.
  const initData = getInitData();
  if (initData) headers.Authorization = `tma ${initData}`;
  return headers;
}

export const AGE_REQUIRED_EVENT = "age-confirmation-required";

export async function apiFetch(path: string, options: ApiFetchOptions = {}): Promise<Response> {
  const method = options.method ?? "GET";
  if (method === "GET" && !options.signal) {
    return responseCache.getOrFetch(
      path,
      options.cacheTtlMs ?? 0,
      () => apiFetchUncached(path, options),
      { force: options.forceRefresh, cacheable: (res) => res.ok },
    );
  }
  const res = await apiFetchUncached(path, options);
  // A completed mutation may change any cached read (feed counts, stats,
  // settings): drop the cache rather than risk stale money-adjacent data.
  if (method !== "GET" && res.ok) responseCache.invalidate();
  if (res.status === 403) {
    const body = await res
      .clone()
      .json()
      .catch(() => null);
    if (body?.error === "age_confirmation_required") window.dispatchEvent(new Event(AGE_REQUIRED_EVENT));
  }
  return res;
}

async function apiFetchUncached(path: string, options: ApiFetchOptions): Promise<Response> {
  const method = options.method ?? "GET";
  const isWrite = method !== "GET";
  const send = async () =>
    fetchWithTimeout(
      `${API_BASE_URL}${path}`,
      {
        method,
        headers: await buildHeaders(options, isWrite),
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      },
      options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      options.signal,
    );

  const res = await send();
  // A 401 with a cached session most likely means the token was
  // revoked/expired server-side: drop it, re-exchange once, and retry the
  // exact same request (same body and headers, so an Idempotency-Key stays
  // stable across the retry and cannot double-apply).
  if (res.status === 401 && session && getInitData()) {
    session = null;
    const fresh = await exchangeSession();
    if (fresh) return send();
  }
  return res;
}

/** UUID for Idempotency-Key headers; falls back when crypto.randomUUID is absent. */
export function newIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `idem-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}
