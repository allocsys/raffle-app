// Thin fetch wrapper for the admin panel's calls to the backend Worker's /admin/* routes
// (mounted separately from the Mini App's /api/* routes, each with its own CORS origin — see
// apps/backend/src/index.ts and src/api/middleware/cors.ts for why they're split).
import { KeyedCache, fetchWithTimeout } from "@/lib/queryCache";
import { resolveApiBaseUrl } from "@/lib/apiBase";

const API_BASE_URL = resolveApiBaseUrl(
  import.meta.env.VITE_API_BASE_URL as string | undefined,
); // validated at build time in vite.config.ts (item 21); "same-origin" -> ""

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
  // FormData sets its own multipart Content-Type.
  const isForm = options.body instanceof FormData;
  if (options.body !== undefined && !isForm) headers["Content-Type"] = "application/json";
  if (options.token) headers.Authorization = `Bearer ${options.token}`;

  return fetchWithTimeout(
    `${API_BASE_URL}${path}`,
    {
      method: options.method ?? "GET",
      headers,
      body:
        options.body instanceof FormData
          ? options.body
          : options.body !== undefined
            ? JSON.stringify(options.body)
            : undefined,
    },
    options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    options.signal,
  );
}

// --- Error messages (incl. 429 rate limiting) --------------------------------
// Backend 429 shape: { error, retryAfterSeconds, message } + Retry-After
// header. Every admin error toast should say when to retry, never raw codes.

/** Seconds to wait before retrying, from the 429 body or Retry-After header
 *  (delta-seconds or HTTP-date). Undefined when neither is present/valid. */
export function retryAfterSeconds(
  body: unknown,
  headers?: Pick<Headers, "get"> | null,
  nowMs = Date.now(),
): number | undefined {
  if (body && typeof body === "object") {
    const raw = (body as Record<string, unknown>).retryAfterSeconds;
    const n = Number(raw);
    if (raw !== undefined && raw !== null && raw !== "" && Number.isFinite(n) && n >= 0) {
      return Math.ceil(n);
    }
  }
  const header = headers?.get("Retry-After")?.trim();
  if (header) {
    const n = Number(header);
    if (Number.isFinite(n) && n >= 0) return Math.ceil(n);
    const at = Date.parse(header);
    if (Number.isFinite(at)) return Math.max(0, Math.ceil((at - nowMs) / 1000));
  }
  return undefined;
}

export function formatRetryDelay(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.ceil(seconds / 60);
  return minutes === 1 ? "1 minute" : `${minutes} minutes`;
}

function isRateLimited(status: number | undefined, body: unknown): boolean {
  if (status === 429) return true;
  if (body && typeof body === "object") {
    const record = body as Record<string, unknown>;
    if (record.retryAfterSeconds !== undefined) return true;
    const code = typeof record.error === "string" ? record.error : "";
    return /rate.?limit|too.?many/i.test(code);
  }
  return false;
}

/** Human error message for a failed admin API call. 429s always carry a
 *  "Retry in …" suffix when the backend says how long to wait. */
export function apiErrorMessage(
  body: unknown,
  fallback: string,
  status?: number,
  headers?: Pick<Headers, "get"> | null,
): string {
  const record =
    body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const message =
    typeof record.message === "string" && record.message.trim()
      ? record.message.trim()
      : undefined;
  if (isRateLimited(status, body)) {
    const base = message ?? "Too many requests — slow down a moment.";
    const wait = retryAfterSeconds(body, headers);
    if (wait === undefined || /retry/i.test(base)) return base;
    return `${base.replace(/[.\s]+$/, "")}. Retry in ${formatRetryDelay(wait)}.`;
  }
  if (message) return message;
  // Bare error codes (e.g. "invalid_credentials") are not user copy; only
  // surface `error` when it already reads like a sentence.
  const error = typeof record.error === "string" ? record.error.trim() : "";
  return error.includes(" ") ? error : fallback;
}
