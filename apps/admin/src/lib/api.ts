// Thin fetch wrapper for the admin panel's calls to the backend Worker's /admin/* routes
// (mounted separately from the Mini App's /api/* routes, each with its own CORS origin — see
// apps/backend/src/index.ts and src/api/middleware/cors.ts for why they're split).
import { KeyedCache, fetchWithTimeout } from "@/lib/queryCache";

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? ""; // same-origin: one service serves API + app + /admin

interface ApiFetchOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  token?: string | null;
  headers?: Record<string, string>;
  /** Abort after this many ms (default 20s). */
  timeoutMs?: number;
  signal?: AbortSignal;
  /**
   * Opt-in TTL cache for safe reads only (plan NEVER-cache list: review
   * queues, users/balances, auth get no TTL). Concurrent identical GETs
   * always dedupe. Mutations invalidate all.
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

export async function apiFetch(path: string, options: ApiFetchOptions = {}): Promise<Response> {
  const method = options.method ?? "GET";
  if (method === "GET" && !options.signal) {
    // Token in the key: a different admin session never sees cached reads.
    return responseCache.getOrFetch(
      `${path}\n${options.token ?? ""}`,
      options.cacheTtlMs ?? 0,
      () => apiFetchUncached(path, options),
      { force: options.forceRefresh, cacheable: (res) => res.ok },
    );
  }
  const res = await apiFetchUncached(path, options);
  if (method !== "GET" && res.ok) responseCache.invalidate();
  return res;
}

function apiFetchUncached(path: string, options: ApiFetchOptions): Promise<Response> {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  if (options.token) headers.Authorization = `Bearer ${options.token}`;

  return fetchWithTimeout(
    `${API_BASE_URL}${path}`,
    {
      method: options.method ?? "GET",
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    },
    options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    options.signal,
  );
}
