// Display-only caching (best-practices item 14) on top of lib/ttlCache.ts.
//
// NEVER-cache law (plan.md): balance/ledger, purchase/idempotency checks,
// top-up/withdrawal/KYC queues, notifications/unread, watchlist, auth/me,
// admin enabled check, draw outcome/seed, and the settings rate inside
// money transactions must NEVER go through here. Money paths keep reading
// platform_settings directly inside their transaction (rate locked at
// submission); only the display quote (GET /api/settings/rate) is cached.
// Payment instructions are the tightest display cache: <=30s TTL plus
// invalidation on every admin settings/payment-config write.
import { createHash } from "node:crypto";
import type { Context } from "hono";
import { sharedTtlCache } from "@/lib/ttlCache";

export const RATE_CACHE_KEY = "display:rate";
export const RATE_CACHE_TTL_MS = 45_000;
export const PAYMENT_CONFIG_CACHE_KEY = "display:payment-config";
export const PAYMENT_CONFIG_CACHE_TTL_MS = 30_000;
export const CATEGORIES_CACHE_KEY = "display:categories";
export const CATEGORIES_CACHE_TTL_MS = 45_000;
export const WINNERS_CACHE_PREFIX = "display:winners:";
export const WINNERS_CACHE_TTL_MS = 20_000;

// HTTP cache contract (item 14):
//  - payment-config is public and identical for everyone.
//  - winners/categories/rate are authenticated reads: private, short.
//  - everything else defaults to no-store (middleware in index.ts).
export const PAYMENT_CONFIG_CACHE_CONTROL =
  "public, max-age=30, stale-while-revalidate=60";
export const PRIVATE_SHORT_CACHE_CONTROL = "private, max-age=15";
export const NO_STORE_CACHE_CONTROL = "no-store";

/** Admin settings/payment-config write: rate + payment instructions stale. */
export function invalidateSettingsDisplayCache(): void {
  sharedTtlCache.invalidate(RATE_CACHE_KEY);
  sharedTtlCache.invalidate(PAYMENT_CONFIG_CACHE_KEY);
}

/** Admin item write (create/update/pause/delete/featured/clone/end). */
export function invalidateCategoriesCache(): void {
  sharedTtlCache.invalidate(CATEGORIES_CACHE_KEY);
}

/** A draw resolved: winners wall (and feed facets) changed. */
export function invalidateWinnersCache(): void {
  sharedTtlCache.invalidate(WINNERS_CACHE_PREFIX);
  invalidateCategoriesCache();
}

/** Weak ETag over the exact JSON body (stable across processes/restarts). */
export function etagForBody(body: unknown): string {
  const hash = createHash("sha256").update(JSON.stringify(body)).digest("base64url");
  return `W/"${hash}"`;
}

function ifNoneMatchMatches(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  return header
    .split(",")
    .map((part) => part.trim())
    .some((part) => part === "*" || part === etag || part === etag.replace(/^W\//, ""));
}

/**
 * JSON response with Cache-Control + ETag; honours If-None-Match with a
 * bodyless 304 carrying the same validators.
 */
export function jsonWithEtag(
  c: Context,
  body: unknown,
  cacheControl: string,
): Response {
  const etag = etagForBody(body);
  c.header("Cache-Control", cacheControl);
  c.header("ETag", etag);
  if (ifNoneMatchMatches(c.req.header("If-None-Match"), etag)) {
    return c.body(null, 304);
  }
  return c.json(body as Record<string, unknown>);
}
